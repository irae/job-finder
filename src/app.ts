import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import send from 'send';
import { createRouter } from './router.ts';
import { openDatabase } from './store/database.ts';
import { JobPageStore } from './store/job-pages.ts';
import { JobStore } from './store/jobs.ts';
import { ApplyAnswersStore } from './store/apply-answers.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import { callJev, type Jev } from './judgment/jev.ts';
import { JevCooldown } from './judgment/cooldown.ts';
import type { ExampleJob } from './routes/judgment.ts';
import { CandidateStore } from './store/candidate.ts';
import { JudgmentStore } from './store/judgments.ts';
import { PipelineStore } from './store/pipeline.ts';
import { RunStore } from './store/runs.ts';
import { RunRunner, type RunTiming } from './runs/runner.ts';
import { listCandidateEntries } from './agent/candidate-list.ts';
import { CandidateFiles } from './store/candidate-files.ts';
import { AgentHub, type AgentTiming, type UpgradeServer } from './agent/hub.ts';
import { startPipeline } from './pipeline/worker.ts';
import type { PipelineQueue } from './pipeline/queue.ts';

export type AppOptions = {
  pipelineQueue?: PipelineQueue;
  fetchPage?: PageFetcher;
  jev?: Jev;
  exampleJobs?: () => ExampleJob[];
  showAllJobsInArchive?: boolean;
  runTiming?: RunTiming;
  agentTiming?: AgentTiming;
  logJudgmentAction?: (message: string) => void;
  uiDir?: string;
  maxClosedFetches?: number;
  now?: () => Date;
};

export function createApp(dataDir: string, options: AppOptions = {}) {
  const db = openDatabase(dataDir);
  const candidates = new CandidateStore(db);
  const answers = new ApplyAnswersStore(db);
  const runs = new RunStore(db);
  const pipelineStore = new PipelineStore(db);
  const judgments = new JudgmentStore(db, candidates, runs, pipelineStore, new JevCooldown(options.runTiming));
  const jev = options.jev ?? callJev;
  const files = new CandidateFiles(dataDir);
  const agent = new AgentHub(db, options.agentTiming, () => listCandidateEntries(candidates, files));
  const pages = new JobPageStore(db, dataDir);
  const pipeline = startPipeline(db, pages, judgments, jev, options.pipelineQueue, options.fetchPage, options);
  const runner = new RunRunner(db, runs, judgments, pipeline, options.runTiming);
  const shutdown = new AbortController();
  const router = createRouter(
    new JobStore(db, dataDir, options.now, options.maxClosedFetches), pages, judgments, candidates, runs, runner,
    jev, agent, files, pipeline, shutdown.signal, options.fetchPage, options.exampleJobs,
    options.showAllJobsInArchive ?? process.env.SHOW_ALL_JOBS_IN_ARCHIVE === '1', options.logJudgmentAction, answers,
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
  const server = createServer(handler);
  let closing: Promise<void> | undefined;
  const close = async () => {
    const drained = server.listening ? new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }) : undefined;
    shutdown.abort();
    agent.close();
    const stopped = await Promise.allSettled([drained, runner.close()]);
    const pipelineClosed = await Promise.allSettled([pipeline.close()]);
    db.close();
    for (const result of [...stopped, ...pipelineClosed]) if (result.status === 'rejected') throw result.reason;
  };
  return { handler, server, attachWebSocket: (server: UpgradeServer) => agent.attachWebSocket(server), pipeline, runner,
    close: () => closing ??= close(),
  };
}
