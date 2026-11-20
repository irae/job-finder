import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobStore } from '../store/jobs.ts';

export function getJobDetail(store: JobStore) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url ?? '', 'http://localhost').searchParams.get('url');
      const detail = url ? store.detail(url) : null;
      if (!detail) return respond(404, { error: 'Job not found' });
      respond(200, detail);
    } catch {
      respond(500, { error: 'Could not load Job' });
    }
  };
}

export function getJobs(store: JobStore) {
  return (_req: IncomingMessage, res: ServerResponse) => {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      respond(200, { jobs: store.list() });
    } catch {
      respond(500, { error: 'Could not load Jobs' });
    }
  };
}
