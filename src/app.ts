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
import { RunRunner, type RunTiming } from './runs/runner.ts';

export type AppOptions = { fetchPage?: PageFetcher; jev?: Jev; exampleJobs?: () => ExampleJob[]; showAllJobsInArchive?: boolean; runTiming?: RunTiming };

export function createApp(dataDir: string, options: AppOptions = {}) {
  const db = openDatabase(dataDir);
  const profiles = new ProfileStore(db, dataDir);
  const runs = new RunStore(db);
  const judgments = new JudgmentStore(db, profiles, runs);
  const jev = options.jev ?? callJev;
  const runner = new RunRunner(db, runs, judgments, profiles, jev, options.runTiming);
  const router = createRouter(
    new JobStore(db, dataDir), new JobPageStore(db, dataDir), judgments, profiles, runs, runner,
    jev, options.fetchPage, options.exampleJobs,
    options.showAllJobsInArchive ?? process.env.SHOW_ALL_JOBS_IN_ARCHIVE === '1',
  );
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  let closing: Promise<void> | undefined;
  return { handler, server: createServer(handler), close: () => closing ??= runner.close().finally(() => db.close()) };
}
