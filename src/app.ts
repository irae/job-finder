import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import Router from 'find-my-way';
import { parseBatch } from './intake/parse.ts';
import { intake } from './intake/intake.ts';
import { openDatabase } from './store/database.ts';
import { JobStore } from './store/jobs.ts';

export function createApp(dataDir: string) {
  const db = openDatabase(dataDir);
  const store = new JobStore(db, dataDir);
  const respond = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const router = Router({ defaultRoute: (_req, res) => respond(res, 404, { error: 'Not found' }) });
  router.on('POST', '/intake', async (req, res) => {
    try {
      let text = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 10_000_000) return respond(res, 413, { error: 'Batch too large' });
      }
      let batch;
      try { batch = parseBatch(text); }
      catch (error) { return respond(res, 400, { error: error instanceof Error ? error.message : 'Invalid batch' }); }
      const results = intake(batch, store);
      const success = results.some(result => ['created', 'updated', 'already known'].includes(result.status));
      respond(res, success ? 200 : 400, { results });
    } catch { respond(res, 500, { error: 'Intake failed' }); }
  });
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  return { handler, server: createServer(handler), close: () => db.close() };
}
