import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Jev } from '../judgment/jev.ts';
import { descriptionCheckIssues, finalScoreIssues, inboxIssues, isObject, parsePrompt } from '../judgment/prompt.ts';
import type { Job, PreviewJob } from '../jobs/job.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JobEvidence } from '../judgment/inputs.ts';
import { usesPill } from '../judgment/pills.ts';
import { intakeDescription } from '../store/description.ts';
import type { BatchEvidence, JudgmentStore, Recorded } from '../store/judgments.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import { jobPageFetcher, type PageFetcher } from '../jobpages/fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from '../jobpages/single.ts';
import { checkDescriptionOnce, descriptionCheckEvidence, descriptionCheckOrder, resolveDescriptionCheck } from '../judgment/description-check.ts';
import type { Outcome } from '../judgment/evaluate.ts';
import type { Prompt } from '../judgment/prompt.ts';
import { json as route, readJson, RequestError } from './http.ts';

export type ExampleJob = Job & Partial<Omit<PreviewJob, keyof Job>> & { page: string };
type DescriptionInput = 'intake' | 'page' | 'auto';
type CheckedText = { text: string; checks?: Recorded[] } | { issue: string; checks?: Recorded[] };
type JobGroup = 'starred' | 'invalid' | 'best' | 'lower' | 'deal-breakers' | 'examples';
const jobGroups: JobGroup[] = ['starred', 'invalid', 'best', 'lower', 'deal-breakers', 'examples'];

function previewJob({ id, url, title, company, locations = [], remote = null, hybrid = null, salary = null, postedAt = null }: Job & Partial<PreviewJob>): PreviewJob {
  return { ...(id ? { id } : {}), url, title, company, locations, remote, hybrid, salary, postedAt };
}

const json = <T extends unknown[]>(handler: (req: IncomingMessage, ...args: T) => unknown) => route(handler, 'Judgment request failed');

function readExampleJobs(): ExampleJob[] {
  return JSON.parse(readFileSync(new URL('../../samples/judgment/jobs.json', import.meta.url), 'utf8'));
}

export function judgmentRoutes(store: JudgmentStore, jobs: JobStore, pages: JobPageStore, jev: Jev,
  examples: () => ExampleJob[] = readExampleJobs, logJudgmentAction?: (message: string) => void,
  fetchPage: PageFetcher = jobPageFetcher(),
) {
  let running = false;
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
      throw new RequestError(promptId === 'all' ? 400 : 404, promptId === 'all' ? 'No Prompts are in use. Turn on Use in Inbox for a saved Prompt.' : 'Prompt not found. Save it first.');
    }
    if (prompts.some(prompt => prompt.archived)) throw new RequestError(400, 'Archived Prompts cannot be previewed. Restore the Prompt first.');
    return prompts;
  }
  const isPromptId = (promptId: unknown) => promptId === 'all' || Number.isInteger(promptId);
  const isDescriptionCheck = (promptId: unknown) => promptId !== 'all' && promptId === store.descriptionCheckPromptId();
  const exampleEvidence = (url: string): JobEvidence | undefined => {
    const example = examples().find(item => item.url === url);
    return example ? { description: { state: null, text: example.page.trim() }, intake: { description: example.page } } : undefined;
  };
  const exampleJudgmentUrl = (url: string) => `example:${url}`;
  function descriptionInput(promptId: unknown, input: unknown): DescriptionInput | null {
    const descriptionCheck = isDescriptionCheck(promptId);
    if (input !== undefined && (!descriptionCheck || (input !== 'intake' && input !== 'page' && input !== 'auto'))) {
      throw new RequestError(400, 'Only the Description Check Prompt takes an input: "intake", "page" or "auto".');
    }
    return descriptionCheck ? input === 'page' ? 'page' : input === 'intake' ? 'intake' : 'auto' : null;
  }
  async function checkedText(url: string, intake: unknown, input: DescriptionInput, fetch: boolean): Promise<CheckedText | null> {
    if (input === 'auto') {
      const text = intakeDescription(intake);
      const prompt = store.descriptionCheckPrompt();
      const checks: Recorded[] = [];
      for (const source of descriptionCheckOrder(text, null, null)) {
        if (source === 'intake' && text && prompt) {
          const evidence = descriptionCheckEvidence(intake as JobEvidence['intake'], text);
          if (fetch) {
            const checked = await checkDescriptionOnce(store, jev, { url, prompt, intake: intake as JobEvidence['intake'], text });
            checks.push(checked);
            if (checked.outcome.status === 'Failed') return { issue: checked.outcome.reason, checks };
            if (checked.outcome.status !== 'Answered') return { issue: 'The Intake description could not be checked.', checks };
            if (resolveDescriptionCheck(prompt, checked.outcome) === 'passed') return { text, checks };
          } else {
            const candidate = await store.candidate([prompt]);
            const outcome = store.previewAnswer({ url, prompt }, evidence, candidate);
            if (!outcome || outcome.status !== 'Answered') return { issue: 'The Intake description has no saved check yet.' };
            if (resolveDescriptionCheck(prompt, outcome) === 'passed') return { text };
          }
        }
        if (source === 'page') {
          const page = await checkedText(url, intake, 'page', fetch);
          return page ? { ...page, checks: [...checks, ...(page.checks ?? [])] } : null;
        }
      }
      return { issue: 'This Job has no usable description.' };
    }
    if (input === 'intake') {
      const text = intakeDescription(intake);
      return text ? { text } : { issue: 'This Job has no Intake description. Preview its Job Page instead.' };
    }
    const limited = (until: string) => ({ issue: `The Job Page is rate-limited until ${until}. Try again later.` });
    const retryAt = pages.refreshAfter(url);
    if (retryAt && Date.parse(retryAt) > Date.now()) return limited(retryAt);
    let page = retryAt ? null : pages.get(url);
    if (!page && fetch) {
      try {
        const fetched = await fetchAndSaveJobPage(pages, fetchPage, url);
        if (fetched?.kind === 'deferred') return limited(fetched.refreshAfter);
        const currentRetry = pages.refreshAfter(url);
        if (currentRetry) return limited(currentRetry);
        page = pages.get(url);
      } catch (error) {
        console.error('Preview could not load Job Page:', error);
        return { issue: 'The Job Page could not be fetched.' };
      }
    }
    if (!page) return null;
    const text = usablePageDescription(page);
    return text ? { text } : { issue: 'The Job Page has no usable description.' };
  }
  async function previewInput(req: IncomingMessage, fetch: boolean) {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.jobUrl !== 'string' || !isPromptId(body.promptId)) {
      throw new RequestError(400, 'Expected a saved Prompt ID (or "all") and a preview Job URL');
    }
    if (Object.keys(body).some(key => key !== 'promptId' && key !== 'jobUrl' && key !== 'input' && key !== 'group')) {
      throw new RequestError(400, 'Preview judges saved Prompts only. Save the Prompt, then send its ID.');
    }
    const input = descriptionInput(body.promptId, body.input);
    const prompts = savedPrompts(body.promptId);
    const legacyPicker = body.group === undefined;
    const group = legacyPicker ? 'starred' : body.group;
    if (typeof group !== 'string' || !jobGroups.includes(group as JobGroup)) throw new RequestError(400, 'Choose a valid Job group.');
    const listed = legacyPicker ? (input ? jobs.starredOrInvalid() : jobs.starred()).map(previewJob) : await groupJobs(group as JobGroup);
    const legacyExamples = legacyPicker && !listed.length;
    const isExample = group === 'examples' || legacyExamples;
    const example = isExample ? examples().find(example => example.url === body.jobUrl)?.page : undefined;
    const url = body.jobUrl;
    const judgmentUrl = isExample ? exampleJudgmentUrl(url) : url;
    if (input) {
      const found = group !== 'examples' && !legacyExamples ? listed.some(job => job.url === url) ? store.evidence(url) : undefined
        : example === undefined ? undefined : { intake: { description: example } };
      if (!found) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
      const checked = !isExample ? await checkedText(url, found.intake, input, fetch)
        : intakeDescription(found.intake) ? { text: intakeDescription(found.intake)! } : { issue: 'This Example Job has no description.' };
      if (!checked || 'issue' in checked) return { url, judgmentUrl, prompts, job: null, issue: checked?.issue ?? null, checks: checked?.checks ?? [] };
      return { url, judgmentUrl, prompts, job: descriptionCheckEvidence(found.intake, checked.text), checks: checked.checks ?? [] };
    }
    const job: JobEvidence | null | undefined = group !== 'examples' && !legacyExamples
      ? listed.some(job => job.url === url) ? store.evidence(url) : undefined
      : example === undefined ? undefined
      : { description: intakeDescription({ description: example }) ? { state: null, text: example.trim() } : { state: 'Invalid', text: null }, intake: { description: example } };
    if (!job) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
    return { url, judgmentUrl, prompts, job };
  }
  async function groupJobs(group: JobGroup): Promise<PreviewJob[]> {
    if (group === 'examples') return examples().slice(0, 20).map(previewJob);
    const listed = group === 'starred' ? jobs.starred() : jobs.list().filter(job => !job.archived &&
      (group === 'invalid' || !job.applied));
    if (group === 'starred') return listed.slice(0, 20).map(previewJob);
    const projections = await store.triageProjections(true);
    const projected = listed.map(job => ({ job, result: projections.forJob(job.url, group !== 'deal-breakers') }));
    const filtered = group === 'invalid' ? projected.filter(({ result }) => result.triage.state === 'Invalid')
      : group === 'deal-breakers' ? projected.filter(({ result }) => result.triage.state !== 'Invalid' && result.dealBreaker)
      : projected.filter(({ result }) => result.triage.state !== 'Invalid' && result.rawScore !== null);
    if (group === 'best') filtered.sort((a, b) => b.result.rawScore! - a.result.rawScore!);
    if (group === 'lower') filtered.sort((a, b) => a.result.rawScore! - b.result.rawScore!);
    return filtered.slice(0, 20).map(({ job }) => previewJob(job));
  }

  async function starredBatchInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || Object.keys(body).some(key => key !== 'promptId' && key !== 'input' && key !== 'group' && key !== 'urls')) throw new RequestError(400, 'A JEV batch takes a Job group and its visible Job URLs.');
    if (!isPromptId(body.promptId)) throw new RequestError(400, 'Expected a saved Prompt ID (or "all")');
    const group = body.group === undefined ? 'starred' : body.group;
    if (typeof group !== 'string' || !jobGroups.includes(group as JobGroup)) throw new RequestError(400, 'Choose a valid Job group.');
    const input = descriptionInput(body.promptId, body.input);
    const prompts = savedPrompts(body.promptId);
    if (body.urls !== undefined && (!Array.isArray(body.urls) || body.urls.length > 20 ||
      body.urls.some(url => typeof url !== 'string' || !url.trim()) || new Set(body.urls).size !== body.urls.length)) {
      throw new RequestError(400, 'Choose up to 20 unique Preview Job URLs.');
    }
    const selected = await groupJobs(group as JobGroup);
    const available = new Set(selected.map(job => job.url));
    const urls = body.urls === undefined ? [...available] : body.urls as string[];
    if (urls.some(url => !available.has(url))) throw new RequestError(409, 'The Preview Job group changed. Refresh it before running this batch.');
    if (!urls.length) throw new RequestError(400, group === 'starred' ? 'Nothing is Starred. Star Jobs or choose another group.' : 'This Job group is empty. Choose another group.');
    return { prompts, urls, input, group: group as JobGroup };
  }
  async function batchEvidence(url: string, job: JobEvidence, input: DescriptionInput, fetch: boolean, group: JobGroup): Promise<BatchEvidence> {
    if (group === 'examples') {
      const text = intakeDescription(job.intake);
      return text ? { job: descriptionCheckEvidence(job.intake, text), checks: [] } : { issue: 'This Example Job has no description.', checks: [] };
    }
    const checked = await checkedText(url, job.intake, input, fetch).catch(error => {
      console.error('Description Check Preview could not load Job Page:', error);
      return { issue: 'The Job Page could not be fetched.', checks: [] };
    });
    if (!checked) return { issue: 'This Job has no cached Job Page.', checks: [] };
    return 'issue' in checked ? { issue: checked.issue, checks: checked.checks ?? [] }
      : { job: descriptionCheckEvidence(job.intake, checked.text), checks: checked.checks ?? [] };
  }
  return {
    prompts: json(() => store.prompts()),
    save: json(async (req, params: { id?: string }) => {
      const prompt = parsePrompt(await readJson(req));
      if (!prompt || String(prompt.id) !== params.id || !prompt.title.trim()) {
        throw new RequestError(400, 'Expected a Prompt with a matching numeric ID and a title');
      }
      if (store.finalScorePromptId() === prompt.id) {
        const issues = finalScoreIssues(prompt);
        if (issues.length) throw new RequestError(400, `This Prompt is the Final Score Prompt. Deselect it in Pipeline first, or fix these issues: ${issues.join(' ')}`);
      }
      if (store.descriptionCheckPromptId() === prompt.id) {
        const issues = descriptionCheckIssues(prompt);
        if (issues.length) throw new RequestError(400, `This Prompt is the Description Check Prompt. Deselect it in Pipeline first, or fix these issues: ${issues.join(' ')}`);
      }
      const restoring = store.prompts().some(existing => existing.id === prompt.id && existing.archived);
      const issues = prompt.enabled && !prompt.archived && !restoring ? inboxIssues(prompt) : [];
      if (issues.length) throw new RequestError(400, `Fix these issues before using this Prompt in the Inbox: ${issues.join(' ')}`);
      const saved = store.savePrompt(prompt);
      if (!saved) throw new RequestError(409, 'Archived Prompts are read-only. Restore the Prompt to edit it.');
      return saved;
    }),
    previewJobs: json(async req => {
      const params = new URL(req.url ?? '', 'http://localhost').searchParams;
      const requested = params.get('group');
      const group = (requested ?? 'starred') as JobGroup;
      if (!jobGroups.includes(group)) throw new RequestError(400, 'Choose a valid Job group.');
      const legacyDescriptionCheck = params.get('promptId') !== null && isDescriptionCheck(Number(params.get('promptId')));
      const listed = requested === null && legacyDescriptionCheck
        ? jobs.starredOrInvalid().slice(0, 20).map(previewJob) : await groupJobs(group);
      if (requested === null) return listed.length
        ? { source: 'starred', jobs: listed, ...(legacyDescriptionCheck ? { starredUrls: jobs.starred().map(job => job.url) } : {}) }
        : { source: 'examples', jobs: await groupJobs('examples') };
      return { group, groups: jobGroups, jobs: listed, starredUrls: jobs.starred().map(job => job.url) };
    }),
    preview: json(async req => {
      const { url, judgmentUrl, prompts, job, issue, checks } = await previewInput(req, true);
      if (!job) {
        store.recordPreviewChecks(checks ?? [], prompts[0]!);
        summarize('Preview', { answered: 0, reused: 0, failed: checks.some(check => check.outcome.status === 'Failed') ? 1 : 0, unchecked: 0, invalid: 0 }, 1);
        return { results: prompts.map(prompt => ({ promptId: prompt.id, outcome: { status: 'Not judged', reason: issue }, reused: false })) };
      }
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      const judged = new Map<number, Promise<{ outcome: Outcome; reused: boolean }>>();
      const judge = (prompt: Prompt, evidence = job) => {
        if (!judged.has(prompt.id)) judged.set(prompt.id, store.runPreview({ url: judgmentUrl, prompt }, evidence, candidate, jev, checks));
        return judged.get(prompt.id)!;
      };
      const results = [];
      for (const prompt of prompts) {
        const fresh = usesPill(prompt.context, '<Outlet>') && !job.description.state
          ? await store.freshOutlet(judgmentUrl, job, candidate, async item => (await judge(item)).outcome) : { outlet: '' };
        results.push({ promptId: prompt.id, ...'outlet' in fresh ? await judge(prompt, { ...job, outlet: fresh.outlet }) : { outcome: fresh, reused: false } });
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
      const { url, judgmentUrl, prompts, job } = await previewInput(req, false);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      return { results: prompts.map(prompt => ({ promptId: prompt.id, outcome: job && store.previewAnswer({ url: judgmentUrl, prompt }, job, candidate) })) };
    }),
    starredBatch: json(async req => {
      const { prompts, urls, input, group } = await starredBatchInput(req);
      if (running) throw new RequestError(409, 'A JEV batch is already in progress');
      running = true;
      try {
        const report = await store.starredBatch(urls, prompts, jev,
          input ? (url, job) => batchEvidence(url, job, input, true, group) : undefined,
          group === 'examples' ? exampleEvidence : undefined, group === 'deal-breakers' ? 'Deal breakers' : group === 'examples' ? 'Example Jobs'
            : group === 'best' ? 'Best score' : group === 'lower' ? 'Lower score' : group === 'invalid' ? 'Invalid' : 'Starred',
          group === 'examples' ? exampleJudgmentUrl : undefined);
        summarize('Starred batch', report, report.problems.length);
        return report;
      } finally { running = false; }
    }),
    starredBatchAnswer: json(async req => {
      const { prompts, urls, input, group } = await starredBatchInput(req);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      const results = await Promise.all(urls.map(async url => {
        const stored = (group === 'examples' ? exampleEvidence(url) : undefined) ?? store.evidence(url);
        if (!stored) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
        const prepared = input ? await batchEvidence(url, stored, input, false, group) : { job: stored, checks: [] };
        const targetUrl = group === 'examples' ? exampleJudgmentUrl(url) : url;
        return prompts.map(prompt => ({ url, promptId: prompt.id,
          outcome: 'issue' in prepared ? null : store.previewAnswer({ url: targetUrl, prompt }, prepared.job, candidate) }));
      }));
      return { results: results.flat() };
    }),
  };
}
