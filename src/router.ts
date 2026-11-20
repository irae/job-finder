import Router from 'find-my-way';
import { postIntake } from './routes/intake.ts';
import { getJobDetail, getJobs } from './routes/jobs.ts';
import type { JobStore } from './store/jobs.ts';

export function createRouter(store: JobStore) {
  const router = Router({
    defaultRoute: (_req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    },
  });
  router.on('POST', '/api/intake', postIntake(store));
  router.on('GET', '/api/jobs', getJobs(store));
  router.on('GET', '/api/job', getJobDetail(store));
  return router;
}
