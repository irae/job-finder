import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRouter } from './router.ts';
import { openDatabase } from './store/database.ts';
import { JobPageStore } from './store/job-pages.ts';
import { JobStore } from './store/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';

export function createApp(dataDir: string, options: { fetchPage?: PageFetcher } = {}) {
  const db = openDatabase(dataDir);
  const router = createRouter(new JobStore(db, dataDir), new JobPageStore(db), options.fetchPage);
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  return { handler, server: createServer(handler), close: () => db.close() };
}
