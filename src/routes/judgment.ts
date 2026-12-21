import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Jev } from '../judgment/jev.ts';
import { descriptionCheckIssues, finalScoreIssues, isObject, parsePrompt } from '../judgment/prompt.ts';
import { ordinaryPromptIssues } from '../pipeline/definition.ts';
import type { Job, PreviewJob } from '../jobs/job.ts';
import { encodeJobId } from '../jobs/job-id.ts';
import type { JobStore } from '../store/jobs.ts';
import type { CandidateDocuments, JobEvidence } from '../judgment/inputs.ts';
import { usesPill } from '../judgment/pills.ts';
import { intakeDescription } from '../store/description.ts';
import type { Describe, JudgmentStore } from '../store/judgments.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import { jobPageFetcher, type PageFetcher } from '../jobpages/fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from '../jobpages/single.ts';
import { checkInPipelineOrder, descriptionCheckEvidence, resolveDescriptionCheck } from '../judgment/description-check.ts';
import type { Outcome } from '../judgment/evaluate.ts';
import type { Prompt } from '../judgment/prompt.ts';
import type { Pipeline } from '../pipeline/worker.ts';
import { json as route, readJson, RequestError } from './http.ts';

export type ExampleJob = Job & Partial<Omit<PreviewJob, keyof Job>> & { page: string };
type DescriptionInput = 'intake' | 'page' | 'auto';
const groupScopes = { starred: 'Starred', invalid: 'Invalid', best: 'Best score', lower: 'Lower score', 'deal-breakers': 'Deal breakers', 'not-run': 'Not run', incomplete: 'Incomplete', stopped: 'Stopped', examples: 'Example Jobs' };
type JobGroup = keyof typeof groupScopes;

function previewJob({ id, url, title, company, locations = [], remote = null, hybrid = null, salary = null, postedAt = null }: Job & Partial<PreviewJob>): PreviewJob {
  return { ...(id ? { id } : {}), url, title, company, locations, remote, hybrid, salary, postedAt };
}

const json = <T extends unknown[]>(handler: (req: IncomingMessage, ...args: T) => unknown) => route(handler, 'Judgment request failed');

function readGroup(group: unknown): JobGroup {
  if (typeof group !== 'string' || !Object.hasOwn(groupScopes, group)) throw new RequestError(400, 'Choose a valid Job group.');
  return group as JobGroup;
}

export function readExampleJobs(): ExampleJob[] {
  return JSON.parse(readFileSync(new URL('../../samples/judgment/jobs.json', import.meta.url), 'utf8'));
}

export function judgmentRoutes(store: JudgmentStore, jobs: JobStore, pages: JobPageStore, jev: Jev,
  examples: () => ExampleJob[] = readExampleJobs, logJudgmentAction?: (message: string) => void,
  fetchPage: PageFetcher = jobPageFetcher(), pipeline?: Pipeline,
) {
  let running: false | 'batch' | 'pipeline' = false;
  function summarize(action: 'Preview' | 'Starred batch', counts: {
    answered: number; reused: number; failed: number; unchecked: number; invalid: number; skipped?: number;
  }, blocked: number) {
    logJudgmentAction?.(`[JEV] ${action}: ${counts.answered} answered, ${counts.reused} reused, ${counts.failed} failed${counts.skipped ? `, ${counts.skipped} skipped` : ''}, ${blocked} blocked, ${counts.unchecked} unchecked, ${counts.invalid} invalid`);
  }
  function savedPrompts(promptId: unknown) {
    const final = store.finalScorePrompt();
    const inUse = store.inUse();
    const prompts = promptId === 'all' ? inUse.length && final && !final.archived ? [...inUse, final] : inUse
      : store.prompts().filter(prompt => prompt.id === promptId);
    if (!prompts.length) {
      throw new RequestError(promptId === 'all' ? 400 : 404, promptId === 'all' ? 'No Prompts are in use. Bind an ordinary Prompt in Pipeline first.' : 'Prompt not found. Save it first.');
    }
    if (prompts.some(prompt => prompt.archived)) throw new RequestError(400, 'Archived Prompts cannot be previewed. Restore the Prompt first.');
    return prompts;
  }
  const isPromptId = (promptId: unknown) => promptId === 'all' || Number.isInteger(promptId);
  const isDescriptionCheck = (promptId: unknown) => promptId !== 'all' && promptId === store.descriptionCheckPromptId();
  async function groupJobs(group: JobGroup): Promise<(Job & Partial<PreviewJob>)[]> {
    if (group === 'examples') return examples().slice(0, 20);
    if (group === 'starred') return jobs.starred().slice(0, 20);
    if (group === 'invalid') return jobs.invalid().slice(0, 20);
    const { forJob } = await store.triageProjections(true);
    const candidates = jobs.list().map(job => ({ job, ...forJob(job.url) }));
    if (group === 'not-run') return candidates.filter(row => {
      if (row.job.archived || row.triage.stopped) return false;
      const attempt = jobs.pipelineAttempt(row.job.url);
      return !attempt || Object.values(attempt.outcomes).every(outcome => outcome.status === 'queued');
    }).slice(0, 20).map(row => row.job);
    if (group === 'incomplete') return candidates.filter(row => !row.job.archived && !row.triage.stopped && row.triage.incomplete).slice(0, 20).map(row => row.job);
    if (group === 'stopped') return candidates.filter(row => row.triage.stopped).slice(0, 20).map(row => row.job);
    const inbox = candidates.filter(row => !row.job.archived && row.job.applied === null && !row.triage.stopped)
      .filter(row => row.triage.state !== 'Invalid');
    const listed = group === 'deal-breakers' ? inbox.filter(row => row.dealBreaker)
      : inbox.filter(row => row.rawScore !== null).sort((a, b) => group === 'best' ? b.rawScore! - a.rawScore! : a.rawScore! - b.rawScore!);
    return listed.slice(0, 20).map(row => row.job);
  }
  const groupOf = (group: unknown) => group === undefined ? jobs.starred().length ? 'starred' : 'examples' : readGroup(group);
  const evidenceFor = (group: JobGroup) => group === 'examples'
    ? (url: string): JobEvidence | undefined => {
      const page = examples().find(example => example.url === url)?.page;
      if (page === undefined) return undefined;
      return { description: intakeDescription({ description: page }) ? { state: null, text: page.trim() } : { state: 'Invalid', text: null }, intake: { description: page } };
    }
    : (url: string) => store.evidence(url);
  function descriptionInput(promptId: unknown, input: unknown): DescriptionInput | null {
    const descriptionCheck = isDescriptionCheck(promptId);
    if (input !== undefined && (!descriptionCheck || (input !== 'intake' && input !== 'page' && input !== 'auto'))) {
      throw new RequestError(400, 'Only the Description Check Prompt takes an input: "intake", "page" or "auto".');
    }
    return descriptionCheck ? input === 'intake' || input === 'page' ? input : 'auto' : null;
  }
  async function checkedText(url: string, intake: unknown, input: DescriptionInput, fetch: boolean): Promise<{ text: string } | { issue: string } | null> {
    if (input === 'intake') {
      const text = intakeDescription(intake);
      return text ? { text } : { issue: 'This Job has no Intake description. Preview its Job Page instead.' };
    }
    const limited = (until: string) => ({ issue: `The Job Page is rate-limited until ${until}. Try again later.` });
    const retryAt = pages.refreshAfter(url);
    if (retryAt && Date.parse(retryAt) > Date.now()) return limited(retryAt);
    let page = retryAt ? null : pages.get(url);
    if (!page && fetch) {
      const fetched = await fetchAndSaveJobPage(pages, fetchPage, url).catch(error => {
        console.error('Description Check Preview could not load Job Page:', error);
        return 'failed' as const;
      });
      if (fetched === 'failed') return { issue: 'The Job Page could not be fetched.' };
      if (fetched?.kind === 'deferred') return limited(fetched.refreshAfter);
      const currentRetry = pages.refreshAfter(url);
      if (currentRetry) return limited(currentRetry);
      page = pages.get(url);
    }
    if (!page) return fetch ? { issue: 'The Job Page could not be loaded.' } : null;
    const text = usablePageDescription(page);
    return text ? { text } : { issue: 'The Job Page has no usable description.' };
  }
  async function checkDescriptionInput<R extends { outcome: Outcome | null }>(url: string, intake: JobEvidence['intake'], input: DescriptionInput,
    prompt: Prompt, example: boolean, fetch: boolean, judge: (job: JobEvidence) => Promise<R | null>): Promise<R | { issue: string } | null> {
    const evidence = (text: string) => descriptionCheckEvidence(intake, text);
    const intakeText = intakeDescription(intake);
    if (example) return intakeText ? judge(evidence(intakeText)) : { issue: 'This Example Job has no description.' };
    if (input !== 'auto') {
      const checked = await checkedText(url, intake, input, fetch);
      return checked && 'text' in checked ? judge(evidence(checked.text)) : checked;
    }
    let result: R | { issue: string } | null = null;
    await checkInPipelineOrder({ intakeText, intakeCheck: null, pageCheck: null }, {
      intake: async text => {
        const judged = result = await judge(evidence(text));
        return judged?.outcome?.status === 'Answered' ? resolveDescriptionCheck(prompt, judged.outcome) : null;
      },
      page: async () => {
        const checked = await checkedText(url, intake, 'page', fetch);
        result = checked && 'text' in checked ? await judge(evidence(checked.text)) : checked;
      },
    });
    return result;
  }
  const describe = (url: string, job: JobEvidence, input: DescriptionInput, prompt: Prompt, group: JobGroup): Describe => async judge => {
    const result = await checkDescriptionInput(url, job.intake, input, prompt, group === 'examples', true, judge);
    return result && 'outcome' in result ? result : { outcome: { status: 'Not judged', reason: result?.issue ?? 'The Job Page could not be loaded.' }, reused: false };
  };
  async function savedAnswers(url: string, job: JobEvidence, prompts: Prompt[], input: DescriptionInput | null, group: JobGroup, candidate: CandidateDocuments) {
    if (!input) return prompts.map(prompt => ({
      url, promptId: prompt.id, ...store.previewAnswer({ url, prompt }, job, candidate),
    }));
    const prompt = prompts[0]!;
    const found = await checkDescriptionInput(url, job.intake, input, prompt, group === 'examples', false,
      async evidence => store.previewAnswer({ url, prompt }, evidence, candidate));
    return [{
      url, promptId: prompt.id,
      outcome: found && 'outcome' in found ? found.outcome : null,
      lastFailure: found && 'lastFailure' in found ? found.lastFailure : null,
    }];
  }
  async function previewInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.jobUrl !== 'string' || !isPromptId(body.promptId)) {
      throw new RequestError(400, 'Expected a saved Prompt ID (or "all") and a preview Job URL');
    }
    if (Object.keys(body).some(key => key !== 'promptId' && key !== 'jobUrl' && key !== 'input' && key !== 'group')) {
      throw new RequestError(400, 'Preview judges saved Prompts only. Save the Prompt, then send its ID.');
    }
    const input = descriptionInput(body.promptId, body.input);
    const prompts = savedPrompts(body.promptId);
    const group = groupOf(body.group);
    const url = body.jobUrl;
    const job = (await groupJobs(group)).some(job => job.url === url) ? evidenceFor(group)(url) : undefined;
    if (!job) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
    return { url, prompts, job, input, group };
  }
  async function batchInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || Object.keys(body).some(key => key !== 'promptId' && key !== 'input' && key !== 'group' && key !== 'urls')) {
      throw new RequestError(400, 'A JEV batch takes a Job group and the URLs it lists.');
    }
    if (!isPromptId(body.promptId)) throw new RequestError(400, 'Expected a saved Prompt ID (or "all")');
    const input = descriptionInput(body.promptId, body.input);
    const prompts = savedPrompts(body.promptId);
    const group = body.group === undefined ? 'starred' : readGroup(body.group);
    const listed = (await groupJobs(group)).map(job => job.url);
    if (body.urls !== undefined && (!Array.isArray(body.urls) || body.urls.some(url => typeof url !== 'string'))) {
      throw new RequestError(400, 'Expected the Job URLs the group lists.');
    }
    const urls = body.urls === undefined ? listed : [...new Set(body.urls as string[])];
    if (urls.some(url => !listed.includes(url))) throw new RequestError(409, 'The Preview Job group changed. Refresh it before running this batch.');
    if (!urls.length) throw new RequestError(400, group === 'starred' ? 'Nothing is Starred. Star Jobs or choose another group.' : 'This Job group is empty. Choose another group.');
    return { prompts, urls, input, group };
  }
  return {
    prompts: json(() => store.prompts()),
    save: json(async (req, params: { id?: string }) => {
      const prompt = parsePrompt(await readJson(req));
      if (!prompt || String(prompt.id) !== params.id || !prompt.title.trim()) {
        throw new RequestError(400, 'Expected a Prompt with a matching numeric ID and a title');
      }
      const role = store.promptRole(prompt.id);
      if (role?.role === 'final-score') {
        const issues = finalScoreIssues(prompt);
        if (issues.length) throw new RequestError(400, `This Prompt is the Final Score Prompt. Unbind it in Pipeline first, or fix these issues: ${issues.join(' ')}`);
      } else if (role?.role === 'description-check') {
        const issues = descriptionCheckIssues(prompt);
        if (issues.length) throw new RequestError(400, `This Prompt is the Description Check Prompt. Unbind it in Pipeline first, or fix these issues: ${issues.join(' ')}`);
      } else if (role?.role === 'ordinary') {
        const issues = ordinaryPromptIssues(prompt);
        if (issues.length) throw new RequestError(400, `This Prompt is in use in the Pipeline (${role.stepId}). Unbind it in Pipeline first, or fix these issues: ${issues.join(' ')}`);
      }
      const saved = store.savePrompt(prompt);
      if (!saved) throw new RequestError(409, 'Archived Prompts are read-only. Restore the Prompt to edit it.');
      return saved;
    }),
    previewPipeline: json(async req => {
      if (!pipeline) throw new RequestError(409, 'Pipeline retry is unavailable.');
      const body = await readJson(req);
      if (!isObject(body)) throw new RequestError(400, 'Choose a real Job to Preview Pipeline.');
      const keys = Object.keys(body);
      const groupRun = 'urls' in body;
      if (groupRun) {
        if (keys.some(key => key !== 'urls' && key !== 'group') || !Array.isArray(body.urls) || body.urls.some(url => typeof url !== 'string')) {
          throw new RequestError(400, 'Choose a real Job to Preview Pipeline.');
        }
      } else if (typeof body.jobUrl !== 'string' || keys.some(key => key !== 'jobUrl' && key !== 'group')) {
        throw new RequestError(400, 'Choose a real Job to Preview Pipeline.');
      }
      const group = groupOf(body.group);
      if (group === 'examples') throw new RequestError(400, 'Example Jobs do not enter the Pipeline.');
      const listed = await groupJobs(group);
      const urls = groupRun ? [...new Set(body.urls as string[])] : [body.jobUrl as string];
      if (!urls.length) throw new RequestError(400, group === 'starred' ? 'Nothing is Starred. Star Jobs or choose another group.' : 'This Job group is empty. Choose another group.');
      if (urls.some(url => !listed.some(job => job.url === url))) throw new RequestError(409, 'The Preview Job group changed. Reload to see the current choices.');
      const present = async (url: string, outcome: { pipelineError: string | null }) => {
        const [stored] = jobs.list(url);
        const projection = (await store.triageProjections(true, url)).forJob(url, true);
        return { url, ...outcome, job: { ...stored, ...projection.triage, judgments: projection.judgments }, pipelineAttempt: jobs.pipelineAttempt(url) };
      };
      const run = async (url: string) => {
        const outcome = await pipeline.runOne(encodeJobId(url));
        if (outcome === false) throw new RequestError(409, 'The Pipeline is disabled or unavailable. Configure it on /pipeline before retrying this Job.');
        return outcome;
      };
      if (!groupRun) {
        const outcome = await run(urls[0]!);
        if (!('pipelineError' in outcome)) return outcome;
        const { url: _url, ...presented } = await present(urls[0]!, outcome);
        return presented;
      }
      if (running) throw new RequestError(409, running === 'batch' ? 'A JEV batch is already in progress' : 'A Pipeline preview is already in progress');
      running = 'pipeline';
      try {
        const results = [];
        let rateLimit: { retryAt: string; probing: boolean } | undefined;
        let index = 0;
        for (; index < urls.length; index++) {
          const blocked = store.jevCooldown.blocked();
          if (blocked) {
            rateLimit = { retryAt: blocked.retryAt, probing: blocked.probing };
            break;
          }
          const outcome = await run(urls[index]!);
          if ('pending' in outcome) {
            if ('pendingReason' in outcome) {
              rateLimit = { retryAt: outcome.retryAt, probing: outcome.probing };
              results.push({ url: urls[index], pending: true, pendingReason: 'jev' as const, retryAt: outcome.retryAt, probing: outcome.probing });
              index++;
              break;
            }
            results.push({ url: urls[index], pending: true });
            continue;
          }
          if ('interrupted' in outcome) {
            results.push({ url: urls[index], interrupted: true });
            continue;
          }
          results.push(await present(urls[index]!, outcome));
        }
        return { results, ...(rateLimit ? { rateLimit, unattempted: urls.length - index } : {}) };
      } finally { running = false; }
    }),
    previewJobs: json(async req => {
      const group = groupOf(new URL(req.url ?? '', 'http://localhost').searchParams.get('group') ?? undefined);
      return { group, jobs: (await groupJobs(group)).map(previewJob), starredUrls: jobs.starred().map(job => job.url) };
    }),
    preview: json(async req => {
      const { url, prompts, job, input, group } = await previewInput(req);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      const replace = group !== 'examples' && input === null;
      const judged = new Map<number, Promise<{ outcome: Outcome; reused: boolean }>>();
      const judge = (prompt: Prompt, evidence: JobEvidence | Describe = job) => {
        if (!judged.has(prompt.id)) judged.set(prompt.id, store.runPreview({ url, prompt }, evidence, candidate, jev, { replace }));
        return judged.get(prompt.id)!;
      };
      const results = [];
      for (const prompt of prompts) {
        if (input) {
          results.push({ promptId: prompt.id, ...await judge(prompt, describe(url, job, input, prompt, group)) });
          continue;
        }
        const fresh = usesPill(prompt.context, '<Outlet>') && !job.description.state
          ? await store.freshOutlet(url, job, candidate, async item => (await judge(item)).outcome) : { outlet: '', outletRecipe: null };
        results.push({ promptId: prompt.id, ...'outlet' in fresh ? await judge(prompt, { ...job, outlet: fresh.outlet, outletRecipe: fresh.outletRecipe }) : { outcome: fresh, reused: false } });
        if (results.at(-1)?.outcome.status === 'Rate limited') break;
      }
      const counts = { answered: 0, reused: 0, failed: 0, blocked: 0, unchecked: 0, invalid: 0 };
      for (const { outcome, reused } of results) {
        switch (outcome.status) {
          case 'Answered': counts[reused ? 'reused' : 'answered']++; break;
          case 'Failed': counts.failed++; break;
          case 'Not judged': counts.blocked++; break;
          case 'Unchecked': counts.unchecked++; break;
          case 'Invalid': counts.invalid++; break;
        }
      }
      summarize('Preview', counts, counts.blocked);
      return { results };
    }),
    previewAnswer: json(async req => {
      const { url, prompts, job, input, group } = await previewInput(req);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      return { results: (await savedAnswers(url, job, prompts, input, group, candidate)).map(({ promptId, outcome, lastFailure }) => ({ promptId, outcome, ...(lastFailure ? { lastFailure } : {}) })) };
    }),
    starredBatch: json(async req => {
      const { prompts, urls, input, group } = await batchInput(req);
      if (running) throw new RequestError(409, running === 'pipeline' ? 'A Pipeline preview is already in progress' : 'A JEV batch is already in progress');
      running = 'batch';
      try {
        const report = await store.starredBatch(urls, prompts, jev, {
          scope: groupScopes[group], evidence: evidenceFor(group),
          describe: input ? (url, job) => describe(url, job, input, prompts[0]!, group) : undefined,
          replace: group !== 'examples' && input === null,
        });
        summarize('Starred batch', report, report.problems.length);
        return report;
      } finally { running = false; }
    }),
    starredBatchAnswer: json(async req => {
      const { prompts, urls, input, group } = await batchInput(req);
      const evidence = evidenceFor(group);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      const results = await Promise.all(urls.map(url => savedAnswers(url, evidence(url)!, prompts, input, group, candidate)));
      return { results: results.flat() };
    }),
  };
}
