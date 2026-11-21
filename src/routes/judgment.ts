import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Jev } from '../judgment/jev.ts';
import { isObject, parsePrompt, promptIssues } from '../judgment/prompt.ts';
import type { JobDescription } from '../store/description.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { json as route, readJson, RequestError } from './http.ts';

export type JudgmentSample = { title: string; company: string; page: string; url: string };

const json = <T extends unknown[]>(handler: (req: IncomingMessage, ...args: T) => unknown) => route(handler, 'Judgment request failed');

function sampleJobs(): JudgmentSample[] {
  return JSON.parse(readFileSync(new URL('../../samples/judgment/jobs.json', import.meta.url), 'utf8'));
}

export function judgmentRoutes(store: JudgmentStore, jev: Jev, samples: () => JudgmentSample[] = sampleJobs) {
  let running = false;
  async function previewInput(req: IncomingMessage) {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.jobUrl !== 'string') throw new RequestError(400, 'Expected a Prompt and a preview Job URL');
    const prompt = parsePrompt(body.prompt);
    if (!prompt) throw new RequestError(400, 'Invalid Prompt');
    const starred = store.starred();
    const sample = starred.length ? undefined : samples().find(sample => sample.url === body.jobUrl)?.page;
    const page: JobDescription | null | undefined = starred.length
      ? starred.some(job => job.url === body.jobUrl) ? store.description(body.jobUrl) : undefined
      : sample === undefined ? undefined : sample.trim() ? { state: null, text: sample } : { state: 'Invalid', text: null };
    if (!page) throw new RequestError(404, 'Preview Job not found. Reload to see the current choices.');
    return { target: { url: body.jobUrl, prompt }, page };
  }
  return {
    prompts: json(() => store.prompts()),
    save: json(async (req, params: { id?: string }) => {
      const prompt = parsePrompt(await readJson(req));
      if (!prompt || String(prompt.id) !== params.id || !prompt.title.trim()) {
        throw new RequestError(400, 'Expected a Prompt with a matching numeric ID and a title');
      }
      const issues = prompt.enabled && !prompt.archived ? promptIssues(prompt) : [];
      if (issues.length) throw new RequestError(400, `Fix these issues before using this Prompt in the Inbox: ${issues.join(' ')}`);
      const saved = store.savePrompt(prompt);
      if (!saved) throw new RequestError(409, 'Archived Prompts are read-only. Restore the Prompt to edit it.');
      return saved;
    }),
    samples: json(() => {
      const starred = store.starred();
      return starred.length ? { source: 'starred', jobs: starred }
        : { source: 'examples', jobs: samples().map(({ url, title, company }) => ({ url, title, company })) };
    }),
    preview: json(async req => {
      const { target, page } = await previewInput(req);
      return store.runPreview(target, page, jev);
    }),
    previewAnswer: json(async req => {
      const { target, page } = await previewInput(req);
      return store.previewAnswer(target, page);
    }),
    batch: json(async () => {
      if (running) throw new RequestError(409, 'A Judgment run is already in progress');
      running = true;
      try { return await store.run(jev); }
      finally { running = false; }
    }),
  };
}
