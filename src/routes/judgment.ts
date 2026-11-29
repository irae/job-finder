import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Jev } from '../judgment/jev.ts';
import { descriptionCheckIssues, finalScoreIssues, inboxIssues, isObject, parsePrompt } from '../judgment/prompt.ts';
import type { Job, PreviewJob } from '../jobs/job.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JobEvidence } from '../judgment/inputs.ts';
import { usesPill } from '../judgment/pills.ts';
import { intakeDescription } from '../store/description.ts';
import type { BatchEvidence, JudgmentStore } from '../store/judgments.ts';
import type { JobPageStore } from '../store/job-pages.ts';
import { jobPageFetcher, type PageFetcher } from '../jobpages/fetch.ts';
import { fetchAndSaveJobPage, usablePageDescription } from '../jobpages/single.ts';
import { descriptionCheckEvidence } from '../judgment/description-check.ts';
import type { Outcome } from '../judgment/evaluate.ts';
import type { Prompt } from '../judgment/prompt.ts';
import { json as route, readJson, RequestError } from './http.ts';

export type ExampleJob = Job & Partial<Omit<PreviewJob, keyof Job>> & { page: string };
type DescriptionInput = 'intake' | 'page';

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
  const pickerJobs = (descriptionCheck: boolean) => descriptionCheck ? jobs.starredOrInvalid() : jobs.starred();
  function descriptionInput(promptId: unknown, input: unknown): DescriptionInput | null {
    const descriptionCheck = isDescriptionCheck(promptId);
    if (input !== undefined && (!descriptionCheck || (input !== 'intake' && input !== 'page'))) {
      throw new RequestError(400, 'Only the Description Check Prompt takes an input, either "intake" or "page".');
    }
    return descriptionCheck ? input === 'page' ? 'page' : 'intake' : null;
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
      const fetched = await fetchAndSaveJobPage(pages, fetchPage, url);
      if (fetched?.kind === 'deferred') return limited(fetched.refreshAfter);
      const currentRetry = pages.refreshAfter(url);
      if (currentRetry) return limited(currentRetry);
      page = pages.get(url);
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
    if (Object.keys(body).some(key => key !== 'promptId' && key !== 'jobUrl' && key !== 'input')) {
      throw new RequestError(400, 'Preview judges saved Prompts only. Save the Prompt, then send its ID.');
    }
    const input = descriptionInput(body.promptId, body.input);
    const prompts = savedPrompts(body.promptId);
    const listed = pickerJobs(input !== null);
    const example = listed.length ? undefined : examples().find(example => example.url === body.jobUrl)?.page;
    const url = body.jobUrl;
    if (input) {
      const found = listed.length ? listed.some(job => job.url === url) ? store.evidence(url) : undefined
        : example === undefined ? undefined : { intake: { description: example } };
      if (!found) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
      const checked = listed.length ? await checkedText(url, found.intake, input, fetch)
        : intakeDescription(found.intake) ? { text: intakeDescription(found.intake)! } : { issue: 'This Example Job has no description.' };
      if (!checked || 'issue' in checked) return { url, prompts, job: null, issue: checked?.issue ?? null };
      return { url, prompts, job: descriptionCheckEvidence(found.intake, checked.text) };
    }
    const job: JobEvidence | null | undefined = listed.length
      ? listed.some(job => job.url === url) ? store.evidence(url) : undefined
      : example === undefined ? undefined
      : { description: intakeDescription({ description: example }) ? { state: null, text: example.trim() } : { state: 'Invalid', text: null }, intake: { description: example } };
    if (!job) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
    return { url, prompts, job };
  }
  async function starredBatchInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || Object.keys(body).some(key => key !== 'promptId' && key !== 'input')) throw new RequestError(400, 'A JEV batch takes no Job list. It judges every Starred Job.');
    if (!isPromptId(body.promptId)) throw new RequestError(400, 'Expected a saved Prompt ID (or "all")');
    const input = descriptionInput(body.promptId, body.input);
    const prompts = savedPrompts(body.promptId);
    const starred = jobs.starred();
    if (!starred.length) throw new RequestError(400, 'Nothing is Starred. Star the Jobs to judge, then run again.');
    return { prompts, urls: starred.map(job => job.url), input };
  }
  async function batchEvidence(url: string, job: JobEvidence, input: DescriptionInput, fetch: boolean): Promise<BatchEvidence> {
    const checked = await checkedText(url, job.intake, input, fetch).catch(error => {
      console.error('Description Check Preview could not load Job Page:', error);
      return { issue: 'The Job Page could not be fetched.' };
    });
    if (!checked) return { issue: 'This Job has no cached Job Page.' };
    return 'issue' in checked ? checked : descriptionCheckEvidence(job.intake, checked.text);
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
    previewJobs: json(req => {
      const promptId = new URL(req.url ?? '', 'http://localhost').searchParams.get('promptId');
      const descriptionCheck = promptId !== null && isDescriptionCheck(Number(promptId));
      const listed = pickerJobs(descriptionCheck);
      if (!listed.length) return { source: 'examples', jobs: examples().map(previewJob) };
      return { source: 'starred', jobs: listed.map(previewJob),
        ...(descriptionCheck ? { starredUrls: jobs.starred().map(job => job.url) } : {}),
      };
    }),
    preview: json(async req => {
      const { url, prompts, job, issue } = await previewInput(req, true);
      if (!job) {
        summarize('Preview', { answered: 0, reused: 0, failed: 0, unchecked: 0, invalid: 0 }, 1);
        return { results: prompts.map(prompt => ({ promptId: prompt.id, outcome: { status: 'Not judged', reason: issue }, reused: false })) };
      }
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      const judged = new Map<number, Promise<{ outcome: Outcome; reused: boolean }>>();
      const judge = (prompt: Prompt, evidence = job) => {
        if (!judged.has(prompt.id)) judged.set(prompt.id, store.runPreview({ url, prompt }, evidence, candidate, jev));
        return judged.get(prompt.id)!;
      };
      const results = [];
      for (const prompt of prompts) {
        const fresh = usesPill(prompt.context, '<Outlet>') && !job.description.state
          ? await store.freshOutlet(url, job, candidate, async item => (await judge(item)).outcome) : { outlet: '' };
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
      const { url, prompts, job } = await previewInput(req, false);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      return { results: prompts.map(prompt => ({ promptId: prompt.id, outcome: job && store.previewAnswer({ url, prompt }, job, candidate) })) };
    }),
    starredBatch: json(async req => {
      const { prompts, urls, input } = await starredBatchInput(req);
      if (running) throw new RequestError(409, 'A JEV batch is already in progress');
      running = true;
      try {
        const report = await store.starredBatch(urls, prompts, jev,
          input ? (url, job) => batchEvidence(url, job, input, true) : undefined);
        summarize('Starred batch', report, report.problems.length);
        return report;
      } finally { running = false; }
    }),
    starredBatchAnswer: json(async req => {
      const { prompts, urls, input } = await starredBatchInput(req);
      const candidate = await store.candidate([...prompts, ...store.inUse()]);
      const results = await Promise.all(urls.map(async url => {
        const stored = store.evidence(url)!;
        const job = input ? await batchEvidence(url, stored, input, false) : stored;
        return prompts.map(prompt => ({ url, promptId: prompt.id, outcome: 'issue' in job ? null : store.previewAnswer({ url, prompt }, job, candidate) }));
      }));
      return { results: results.flat() };
    }),
  };
}
