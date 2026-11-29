import type { IncomingMessage, ServerResponse } from 'node:http';
import { intake } from '../intake/intake.ts';
import type { JobStore } from '../store/jobs.ts';
import { encodeJobId } from '../jobs/job-id.ts';
import type { Pipeline } from '../pipeline/worker.ts';

export function postIntake(store: JobStore, pipeline: Pick<Pipeline, 'enqueue'>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const respond = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      let text = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 10_000_000) return respond(413, { error: 'Batch too large' });
      }
      let body: unknown;
      try { body = JSON.parse(text); }
      catch { return respond(400, { error: 'Invalid JSON' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return respond(400, { error: 'Expected source and a non-empty jobs array' });
      const { source, jobs } = body as Record<string, unknown>;
      if (typeof source !== 'string' || !/^[a-z0-9-]+$/.test(source) || !Array.isArray(jobs) || jobs.length === 0) return respond(400, { error: 'Expected source and a non-empty jobs array' });
      const changed: string[] = [];
      const results = intake({ source, jobs }, store, url => changed.push(url));
      const success = results.some(result => ['created', 'updated', 'already known'].includes(result.status));
      const failed = results.some(result => result.status === 'failed-to-write');
      respond(success ? 200 : failed ? 500 : 400, { results });
      for (const url of changed) pipeline.enqueue(encodeJobId(url));
    } catch (error) {
      if (!res.headersSent) respond(500, { error: 'Intake failed' });
      else console.error('Could not queue Intake Jobs:', error);
    }
  };
}
