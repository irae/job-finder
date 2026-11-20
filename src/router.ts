import Router from 'find-my-way';
import { postIntake } from './routes/intake.ts';
import { getJobPageBackfill } from './routes/job-pages.ts';
import { getJobDetail, getJobs } from './routes/jobs.ts';
import type { PageFetcher } from './jobpages/fetch.ts';
import type { JobPageStore } from './store/job-pages.ts';
import type { JobStore } from './store/jobs.ts';

export function createRouter(store: JobStore, pages: JobPageStore, fetchPage?: PageFetcher) {
  const router = Router({
    defaultRoute: (_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    },
  });
  router.on('POST', '/api/intake', postIntake(store));
  router.on('GET', '/api/jobs', getJobs(store));
  router.on('GET', '/api/job', getJobDetail(store));
  router.on('GET', '/api/job-pages/backfill', getJobPageBackfill(pages, fetchPage));
  return router;
}
