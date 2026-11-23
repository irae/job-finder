import Router from 'find-my-way';
import { json } from './routes/http.ts';
import { postJudgeJob } from './routes/judge-job.ts';
import { postIntake } from './routes/intake.ts';
import { getJobPageBackfill } from './routes/job-pages.ts';
import { getJobCounts, getJobDetail, getJobs, putFlags } from './routes/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import type { JobPageStore } from './store/job-pages.ts';
import type { JobStore } from './store/jobs.ts';
import type { JudgmentStore } from './store/judgments.ts';
import type { Jev } from './judgment/jev.ts';
import { profileRoutes } from './routes/profile.ts';
import type { ProfileStore } from './store/profile.ts';
import type { RunRunner } from './runs/runner.ts';
import { estimateRun, getRuns, startRun, stopRun, streamRuns } from './routes/runs.ts';
import type { RunStore } from './store/runs.ts';
import { judgmentRoutes, type ExampleJob } from './routes/judgment.ts';

export function createRouter(
  store: JobStore, pages: JobPageStore, judgments: JudgmentStore, profiles: ProfileStore, runs: RunStore, runner: RunRunner, jev: Jev, fetchPage?: PageFetcher,
  examples?: () => ExampleJob[], showAllInArchive = false,
) {
  const router = Router({
    maxParamLength: Infinity,
    defaultRoute: (_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    },
  });
  router.on('POST', '/api/intake', postIntake(store));
  const judgment = judgmentRoutes(judgments, store, jev, examples);
  router.on('GET', '/api/jobs', getJobs(store, judgments, showAllInArchive));
  router.on('GET', '/api/jobs/:id', getJobDetail(store, judgments, showAllInArchive));
  router.on('GET', '/api/jobs/counts', getJobCounts(store, judgments, showAllInArchive));
  router.on('GET', '/api/status', json(() => ({
    promptsInUse: judgments.inUse().length,
    selectedProfile: profiles.selected()?.path ?? null,
    totalJobs: store.count(),
  }), 'Could not load status'));
  router.on('POST', '/api/jobs/:id/judge', postJudgeJob(store, judgments, jev));
  router.on('PUT', '/api/jobs/:id/flags', putFlags(store));
  const profile = profileRoutes(profiles);
  router.on('GET', '/api/profile', profile.get);
  router.on('PUT', '/api/profile/selected', profile.select);
  router.on('GET', '/api/prompts', judgment.prompts);
  router.on('PUT', '/api/prompts/:id', judgment.save);
  router.on('GET', '/api/judgment/preview-jobs', judgment.previewJobs);
  router.on('POST', '/api/judgment/preview', judgment.preview);
  router.on('POST', '/api/judgment/preview/answer', judgment.previewAnswer);
  router.on('POST', '/api/judgment/starred-batch', judgment.starredBatch);
  router.on('POST', '/api/judgment/starred-batch/answer', judgment.starredBatchAnswer);
  router.on('GET', '/api/runs', getRuns(runs));
  router.on('GET', '/api/runs/estimate', estimateRun(runner));
  router.on('POST', '/api/runs/start', startRun(runner));
  router.on('POST', '/api/runs/stop', stopRun(runner));
  router.on('GET', '/api/runs/stream', streamRuns(runner));
  router.on('GET', '/api/job-pages/backfill', getJobPageBackfill(pages, fetchPage));
  return router;
}
