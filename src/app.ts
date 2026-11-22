import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRouter } from './router.ts';
import { openDatabase } from './store/database.ts';
import { JobPageStore } from './store/job-pages.ts';
import { JobStore } from './store/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import { callJev, type Jev } from './judgment/jev.ts';
import type { ExampleJob } from './routes/judgment.ts';
import { ProfileStore } from './store/profile.ts';
import { JudgmentStore } from './store/judgments.ts';
import { RunStore } from './store/runs.ts';

export type AppOptions = { fetchPage?: PageFetcher; jev?: Jev; exampleJobs?: () => ExampleJob[]; showAllJobsInArchive?: boolean };

export function createApp(dataDir: string, options: AppOptions = {}) {
  const db = openDatabase(dataDir);
  const profiles = new ProfileStore(db, dataDir);
  const runs = new RunStore(db);
  const router = createRouter(
    new JobStore(db, dataDir), new JobPageStore(db, dataDir), new JudgmentStore(db, profiles, runs), profiles, runs,
    options.jev ?? callJev, options.fetchPage, options.exampleJobs,
    options.showAllJobsInArchive ?? process.env.SHOW_ALL_JOBS_IN_ARCHIVE === '1',
  );
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  return { handler, server: createServer(handler), close: () => db.close() };
}
