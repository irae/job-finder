import type { IncomingMessage, ServerResponse } from 'node:http';
import { views, type Flags, type JobStore, type View } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError, respond } from './http.ts';

function hiddenUrls(judgments: JudgmentStore, params: URLSearchParams) {
  if (params.get('hideDealBreakers') !== 'true') return new Set<string>();
  return judgments.dealBreakerUrls();
}

const viewParam = (params: URLSearchParams) => {
  const view = params.get('view');
  if (view === null) return undefined;
  if (!views.includes(view as View)) throw new RequestError(400, 'Unknown view');
  return view as View;
};

const query = (req: IncomingMessage) => new URL(req.url ?? '', 'http://localhost').searchParams;

export function getJobDetail(store: JobStore, judgments: JudgmentStore) {
  return json(req => {
    const params = query(req);
    const id = params.get('id');
    const url = id ? decodeJobId(id) : null;
    const detail = url ? store.detail(url, hiddenUrls(judgments, params), viewParam(params)) : null;
    if (!detail) throw new RequestError(404, 'Job not found');
    return { ...detail, judgments: judgments.forJob(detail.job.url) };
  }, 'Could not load Job');
}

export function getJobs(store: JobStore, judgments: JudgmentStore) {
  return json(req => {
    const params = query(req);
    const hidden = hiddenUrls(judgments, params);
    const jobs = store.list(viewParam(params)).filter(job => !hidden.has(job.url));
    const judgmentsByUrl = judgments.forJobs(jobs.map(job => job.url));
    return { jobs: jobs.map(job => ({ ...job, judgments: judgmentsByUrl.get(job.url)! })) };
  }, 'Could not load Jobs');
}

export function getJobCounts(store: JobStore, judgments: JudgmentStore) {
  return json(req => store.counts(hiddenUrls(judgments, query(req))), 'Could not count Jobs');
}

export function putFlags(store: JobStore) {
  return json(async req => {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.id !== 'string') throw new RequestError(400, 'Expected a Job id');
    const flags: Partial<Flags> = {};
    for (const flag of ['starred', 'read', 'archived'] as const) {
      if (body[flag] === undefined) continue;
      if (typeof body[flag] !== 'boolean') throw new RequestError(400, `Expected ${flag} to be true or false`);
      flags[flag] = body[flag];
    }
    const result = store.setFlags(decodeJobId(body.id), flags);
    if (result === 'not-found') throw new RequestError(404, 'Job not found');
    if (result === 'invalid') throw new RequestError(409, 'An Invalid Job cannot be Starred');
    return { id: body.id, ...result };
  }, 'Could not update Job');
}
