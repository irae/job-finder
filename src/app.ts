import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRouter } from './router.ts';
import { openDatabase } from './store/database.ts';
import { JobPageStore } from './store/job-pages.ts';
import { JobStore } from './store/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import { callJev, type Jev } from './judgment/jev.ts';
import type { JudgmentSample } from './routes/judgment.ts';
import { JudgmentStore } from './store/judgments.ts';

export type AppOptions = { fetchPage?: PageFetcher; jev?: Jev; profilePath?: string; judgmentSamples?: () => JudgmentSample[] };

export function createApp(dataDir: string, options: AppOptions = {}) {
  const db = openDatabase(dataDir);
  const router = createRouter(
    new JobStore(db, dataDir), new JobPageStore(db, dataDir), new JudgmentStore(db, dataDir, options.profilePath),
    options.jev ?? callJev, options.fetchPage, options.judgmentSamples,
  );
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  return { handler, server: createServer(handler), close: () => db.close() };
}
