import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRouter } from './router.ts';
import { openDatabase } from './store/database.ts';
import { JobStore } from './store/jobs.ts';

export function createApp(dataDir: string) {
  const db = openDatabase(dataDir);
  const router = createRouter(new JobStore(db, dataDir));
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  return { handler, server: createServer(handler), close: () => db.close() };
}
