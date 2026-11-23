import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRouter } from './router.ts';
import { openDatabase } from './store/database.ts';
import { JobPageStore } from './store/job-pages.ts';
import { JobStore } from './store/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import { callJev, type Jev } from './judgment/jev.ts';
import type { ExampleJob } from './routes/judgment.ts';
import { CandidateStore } from './store/candidate.ts';
import { JudgmentStore } from './store/judgments.ts';
import { RunStore } from './store/runs.ts';
import { RunRunner, type RunTiming } from './runs/runner.ts';

export type AppOptions = {
  fetchPage?: PageFetcher;
  jev?: Jev;
  exampleJobs?: () => ExampleJob[];
  showAllJobsInArchive?: boolean;
  runTiming?: RunTiming;
  readCandidateFile?: (path: string) => Promise<string>;
  logJudgmentAction?: (message: string) => void;
};

export function createApp(dataDir: string, options: AppOptions = {}) {
  const db = openDatabase(dataDir);
  const candidates = new CandidateStore(db, dataDir, { readFile: options.readCandidateFile });
  const runs = new RunStore(db);
  const judgments = new JudgmentStore(db, candidates, runs);
  const jev = options.jev ?? callJev;
  const runner = new RunRunner(db, runs, judgments, candidates, jev, options.runTiming);
  const router = createRouter(
    new JobStore(db, dataDir), new JobPageStore(db, dataDir), judgments, candidates, runs, runner,
    jev, options.fetchPage, options.exampleJobs,
    options.showAllJobsInArchive ?? process.env.SHOW_ALL_JOBS_IN_ARCHIVE === '1', options.logJudgmentAction,
  );
  const handler = (req: IncomingMessage, res: ServerResponse) => router.lookup(req, res);
  let closing: Promise<void> | undefined;
  return { handler, server: createServer(handler), close: () => closing ??= runner.close().finally(() => db.close()) };
}
