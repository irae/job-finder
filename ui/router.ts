import { createRouter, createWebHistory, type RouterHistory } from 'vue-router';
import BrowserAgentHelpPage from './BrowserAgentHelpPage.vue';
import CandidatePage from './CandidatePage.vue';
import JobDetailPage from './JobDetailPage.vue';
import JobsPage from './JobsPage.vue';
import JudgmentPage from './JudgmentPage.vue';
import NotFoundPage from './NotFoundPage.vue';
import PipelinePage from './PipelinePage.vue';
import RunsPage from './RunsPage.vue';

import { views } from '../src/jobs/job.ts';

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  return createRouter({
    history,
    routes: [
      { path: '/', redirect: '/inbox' },
      ...views.map(view => ({
        path: `/${view}`,
        meta: { view },
        children: [
          { path: '', component: JobsPage, meta: { view } },
          { path: ':jobId', component: JobDetailPage, meta: { view } },
        ],
      })),
      { path: '/candidate', component: CandidatePage, meta: { view: 'candidate' } },
      { path: '/profile', redirect: '/candidate' },
      {
        path: '/judgment',
        meta: { view: 'judgment' },
        children: [
          { path: '', component: JudgmentPage, meta: { view: 'judgment' } },
          { path: ':jobId', component: JobDetailPage, meta: { view: 'judgment', listView: 'starred' } },
        ],
      },
      { path: '/pipeline', component: PipelinePage, meta: { view: 'pipeline' } },
      { path: '/runs', component: RunsPage, meta: { view: 'runs' } },
      { path: '/help/browser-agent', component: BrowserAgentHelpPage, meta: { view: 'help' } },
      { path: '/:pathMatch(.*)*', component: NotFoundPage },
    ],
  });
}
