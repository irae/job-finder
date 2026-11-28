import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import send from 'send';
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
import { listCandidateEntries } from './agent/candidate-list.ts';
import { CandidateFiles } from './store/candidate-files.ts';
import { AgentHub, type AgentTiming, type UpgradeServer } from './agent/hub.ts';

export type AppOptions = {
  fetchPage?: PageFetcher;
  jev?: Jev;
  exampleJobs?: () => ExampleJob[];
  showAllJobsInArchive?: boolean;
  runTiming?: RunTiming;
  agentTiming?: AgentTiming;
  logJudgmentAction?: (message: string) => void;
  uiDir?: string;
};

export function createApp(dataDir: string, options: AppOptions = {}) {
  const db = openDatabase(dataDir);
  const candidates = new CandidateStore(db);
  const runs = new RunStore(db);
  const judgments = new JudgmentStore(db, candidates, runs);
  const jev = options.jev ?? callJev;
  const runner = new RunRunner(db, runs, judgments, jev, options.runTiming);
  const files = new CandidateFiles(dataDir);
  const agent = new AgentHub(db, options.agentTiming, () => listCandidateEntries(candidates, files));
  const router = createRouter(
    new JobStore(db, dataDir), new JobPageStore(db, dataDir), judgments, candidates, runs, runner,
    jev, agent, files, options.fetchPage, options.exampleJobs,
    options.showAllJobsInArchive ?? process.env.SHOW_ALL_JOBS_IN_ARCHIVE === '1', options.logJudgmentAction,
  );
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url?.split('?', 1)[0] ?? '/';
    if (!options.uiDir || path === '/api' || path.startsWith('/api/')
        || (req.method !== 'GET' && req.method !== 'HEAD')) {
      return router.lookup(req, res);
    }
    send(req, path.startsWith('/assets/') || path === '/favicon.svg' || path === '/favicon.ico'
      || path === '/apple-touch-icon.png' || path === '/manifest.webmanifest'
      || path === '/icon-192.png' || path === '/icon-512.png' ? path : '/index.html', { root: options.uiDir }).pipe(res);
  };
  let closing: Promise<void> | undefined;
  return {
    handler,
    server: createServer(handler),
    attachWebSocket: (server: UpgradeServer) => agent.attachWebSocket(server),
    close: () => closing ??= runner.close().finally(() => { agent.close(); db.close(); }),
  };
}
