import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobStore } from '../store/jobs.ts';
import type { JudgmentStore } from '../store/judgments.ts';

function inboxJobs(store: JobStore, judgments: JudgmentStore, params: URLSearchParams) {
  const jobs = store.list();
  if (params.get('hideDealBreakers') !== 'true') return jobs;
  const hidden = new Set(judgments.inbox().filter(job => job.dealBreakers.length > 0).map(job => job.url));
  return jobs.filter(job => !hidden.has(job.url));
}

export function getJobDetail(store: JobStore, judgments: JudgmentStore) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const params = new URL(req.url ?? '', 'http://localhost').searchParams;
      const url = params.get('url');
      const detail = url ? store.detail(url, inboxJobs(store, judgments, params)) : null;
      if (!detail) return respond(404, { error: 'Job not found' });
      respond(200, detail);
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
      respond(200, { jobs: inboxJobs(store, judgments, params) });
    } catch {
      respond(500, { error: 'Could not load Jobs' });
    }
  };
}
