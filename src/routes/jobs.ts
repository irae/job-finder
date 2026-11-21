import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobStore } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';
import { decodeJobId } from '../jobs/job-id.ts';
import { isObject } from '../judgment/prompt.ts';
import { json, readJson, RequestError } from './http.ts';

function hiddenUrls(judgments: JudgmentStore, params: URLSearchParams) {
  if (params.get('hideDealBreakers') !== 'true') return new Set<string>();
  return new Set(judgments.inbox().filter(job => job.dealBreakers.length > 0).map(job => job.url));
}

export function getJobDetail(store: JobStore, judgments: JudgmentStore) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const params = new URL(req.url ?? '', 'http://localhost').searchParams;
      const id = params.get('id');
      const url = id ? decodeJobId(id) : null;
      const hidden = hiddenUrls(judgments, params);
      const detail = url ? store.detail(url, hidden) : null;
      if (!detail) return respond(404, { error: 'Job not found' });
      respond(200, { ...detail, judgments: judgments.forJob(detail.job.url) });
    } catch {
      respond(500, { error: 'Could not load Job' });
    }
  };
}

export function getJobs(store: JobStore, judgments: JudgmentStore) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const params = new URL(req.url ?? '', 'http://localhost').searchParams;
      const hidden = hiddenUrls(judgments, params);
      respond(200, { jobs: store.list().filter(job => !hidden.has(job.url)) });
    } catch {
      respond(500, { error: 'Could not load Jobs' });
    }
  };
}

export function putStarred(store: JobStore) {
  return json(async req => {
    const body = await readJson(req);
    if (!isObject(body) || typeof body.url !== 'string' || typeof body.starred !== 'boolean') {
      throw new RequestError(400, 'Expected a Job URL and a starred flag');
    }
    if (!store.setStarred(body.url, body.starred)) throw new RequestError(404, 'Job not found');
    return { url: body.url, starred: body.starred };
  }, 'Could not update Job');
}
