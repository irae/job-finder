import type { IncomingMessage, ServerResponse } from 'node:http';
import type { JobStore } from '../store/jobs.ts';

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
