import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseBatch } from '../intake/parse.ts';
import { intake } from '../intake/intake.ts';
import type { JobStore } from '../store/jobs.ts';

export function postIntake(store: JobStore) {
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
      let batch;
      try { batch = parseBatch(text); }
      catch (error) { return respond(400, { error: error instanceof Error ? error.message : 'Invalid batch' }); }
      const results = intake(batch, store);
      const success = results.some(result => ['created', 'updated', 'already known'].includes(result.status));
      const failed = results.some(result => result.status === 'failed-to-write');
      respond(success ? 200 : failed ? 500 : 400, { results });
    } catch { respond(500, { error: 'Intake failed' }); }
  };
}
