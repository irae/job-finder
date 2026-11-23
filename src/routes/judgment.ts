import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Jev } from '../judgment/jev.ts';
import { isObject, parsePrompt, promptIssues } from '../judgment/prompt.ts';
import type { Job, PreviewJob } from '../jobs/job.ts';
import type { JobStore } from '../store/jobs.ts';
import type { JobDescription } from '../store/description.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { json as route, readJson, RequestError } from './http.ts';

export type ExampleJob = Job & Partial<Omit<PreviewJob, keyof Job>> & { page: string };

function previewJob({ id, url, title, company, locations = [], remote = null, hybrid = null, salary = null, postedAt = null }: Job & Partial<PreviewJob>): PreviewJob {
  return { ...(id ? { id } : {}), url, title, company, locations, remote, hybrid, salary, postedAt };
}

const json = <T extends unknown[]>(handler: (req: IncomingMessage, ...args: T) => unknown) => route(handler, 'Judgment request failed');

function readExampleJobs(): ExampleJob[] {
  return JSON.parse(readFileSync(new URL('../../samples/judgment/jobs.json', import.meta.url), 'utf8'));
}

export function judgmentRoutes(store: JudgmentStore, jobs: JobStore, jev: Jev, examples: () => ExampleJob[] = readExampleJobs) {
  let running = false;
  function savedPrompts(promptId: unknown) {
    const prompts = promptId === 'all' ? store.inUse() : store.prompts().filter(prompt => prompt.id === promptId);
    if (!prompts.length) {
      throw new RequestError(promptId === 'all' ? 400 : 404, promptId === 'all' ? 'No Prompts are in use. Turn on Use in Inbox for a saved Prompt.' : 'Prompt not found. Save it first.');
    }
    if (prompts.some(prompt => prompt.archived)) throw new RequestError(400, 'Archived Prompts cannot be previewed. Restore the Prompt first.');
    return prompts;
  }
  const isPromptId = (promptId: unknown) => promptId === 'all' || Number.isInteger(promptId);
  async function previewInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.jobUrl !== 'string' || !isPromptId(body.promptId)) {
      throw new RequestError(400, 'Expected a saved Prompt ID (or "all") and a preview Job URL');
    }
    if (Object.keys(body).some(key => key !== 'promptId' && key !== 'jobUrl')) {
      throw new RequestError(400, 'Preview judges saved Prompts only. Save the Prompt, then send its ID.');
    }
    const prompts = savedPrompts(body.promptId);
    const starred = jobs.starred();
    const example = starred.length ? undefined : examples().find(example => example.url === body.jobUrl)?.page;
    const page: JobDescription | null | undefined = starred.length
      ? starred.some(job => job.url === body.jobUrl) ? store.description(body.jobUrl) : undefined
      : example === undefined ? undefined : example.trim() ? { state: null, text: example } : { state: 'Invalid', text: null };
    if (!page) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
    return { url: body.jobUrl, prompts, page };
  }
  async function starredBatchInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || Object.keys(body).some(key => key !== 'promptId')) throw new RequestError(400, 'A JEV batch takes no Job list. It judges every Starred Job.');
    if (!isPromptId(body.promptId)) throw new RequestError(400, 'Expected a saved Prompt ID (or "all")');
    const prompts = savedPrompts(body.promptId);
    const starred = jobs.starred();
    if (!starred.length) throw new RequestError(400, 'Nothing is Starred. Star the Jobs to judge, then run again.');
    return { prompts, urls: starred.map(job => job.url) };
  }
  return {
    prompts: json(() => store.prompts()),
    save: json(async (req, params: { id?: string }) => {
      const prompt = parsePrompt(await readJson(req));
      if (!prompt || String(prompt.id) !== params.id || !prompt.title.trim()) {
        throw new RequestError(400, 'Expected a Prompt with a matching numeric ID and a title');
      }
      const restoring = store.prompts().some(existing => existing.id === prompt.id && existing.archived);
      const issues = prompt.enabled && !prompt.archived && !restoring ? promptIssues(prompt) : [];
      if (issues.length) throw new RequestError(400, `Fix these issues before using this Prompt in the Inbox: ${issues.join(' ')}`);
      const saved = store.savePrompt(prompt);
      if (!saved) throw new RequestError(409, 'Archived Prompts are read-only. Restore the Prompt to edit it.');
      return saved;
    }),
    previewJobs: json(() => {
      const starred = jobs.starred();
      return starred.length ? { source: 'starred', jobs: starred.map(previewJob) }
        : { source: 'examples', jobs: examples().map(previewJob) };
    }),
    preview: json(async req => {
      const { url, prompts, page } = await previewInput(req);
      const results = [];
      for (const prompt of prompts) results.push({ promptId: prompt.id, ...await store.runPreview({ url, prompt }, page, jev) });
      return { results };
    }),
    previewAnswer: json(async req => {
      const { url, prompts, page } = await previewInput(req);
      return { results: prompts.map(prompt => ({ promptId: prompt.id, outcome: store.previewAnswer({ url, prompt }, page) })) };
    }),
    starredBatch: json(async req => {
      const { prompts, urls } = await starredBatchInput(req);
      if (running) throw new RequestError(409, 'A JEV batch is already in progress');
      running = true;
      try { return await store.starredBatch(urls, prompts, jev); }
      finally { running = false; }
    }),
    starredBatchAnswer: json(async req => {
      const { prompts, urls } = await starredBatchInput(req);
      return { results: urls.flatMap(url => {
        const page = store.description(url)!;
        return prompts.map(prompt => ({ url, promptId: prompt.id, outcome: store.previewAnswer({ url, prompt }, page) }));
      }) };
    }),
  };
}
