import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { evaluate, prepare } from '../judgment/evaluate.ts';
import type { Jev } from '../judgment/jev.ts';
import { isId, isObject, parsePrompt } from '../judgment/prompt.ts';
import type { JudgmentStore } from '../store/judgments.ts';

export type JudgmentSample = { id: number; title: string; company: string; page: string; url: string };

function sampleJobs(): JudgmentSample[] {
  return JSON.parse(readFileSync(new URL('../../samples/judgment/jobs.json', import.meta.url), 'utf8'));
}

function respond(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 10_000_000) throw new RequestError(413, 'Request too large');
  }
  try { return JSON.parse(text); }
  catch { throw new RequestError(400, 'Invalid JSON'); }
}

class RequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json<T extends unknown[]>(handler: (req: IncomingMessage, ...args: T) => unknown) {
  return async (req: IncomingMessage, res: ServerResponse, ...args: T) => {
    try {
      if (req.method === 'POST' && req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        throw new RequestError(415, 'Expected application/json');
      }
      respond(res, 200, await handler(req, ...args));
    }
    catch (error) {
      if (error instanceof RequestError) respond(res, error.status, { error: error.message });
      else respond(res, 500, { error: 'Judgment request failed' });
    }
  };
}

export function judgmentRoutes(store: JudgmentStore, jev: Jev, samples: () => JudgmentSample[] = sampleJobs) {
  let running = false;
  return {
    prompts: json(() => store.prompts()),
    save: json(async (req, params: { id?: string }) => {
      const prompt = parsePrompt(await readJson(req));
      if (!prompt || String(prompt.id) !== params.id || !prompt.title.trim()) {
        throw new RequestError(400, 'Expected a Prompt with a matching numeric ID and a title');
      }
      return store.savePrompt(prompt);
    }),
    samples: json(() => samples().map(({ id, title, company }) => ({ id, title, company }))),
    previewJobs: json(() => store.previewJobs()),
    preview: json(async req => {
      const body = await readJson(req);
      if (!isObject(body) || !(isId(body.jobId) && body.jobUrl === undefined ||
          body.jobId === undefined && typeof body.jobUrl === 'string' && body.jobUrl.trim())) {
        throw new RequestError(400, 'Expected a Prompt and either a sample ID or a live Job URL');
      }
      const prompt = parsePrompt(body.prompt);
      if (!prompt) throw new RequestError(400, 'Invalid Prompt');
      const page = typeof body.jobUrl === 'string'
        ? store.previewPage(body.jobUrl)
        : samples().find(sample => sample.id === body.jobId)?.page ?? null;
      if (page === null) throw new RequestError(404, 'Job not found');
      return evaluate(jev, prepare(prompt, page, store.profile([prompt])));
    }),
    batch: json(async () => {
      if (running) throw new RequestError(409, 'A Judgment run is already in progress');
      running = true;
      try { return await store.run(jev); }
      finally { running = false; }
    }),
    inbox: json(() => ({ jobs: store.inbox() })),
  };
}
