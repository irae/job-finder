// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { agentStatus, resetAgentStream } from '../../../ui/agent-stream.ts';
import AppIcon from '../../../ui/AppIcon.vue';
import AppToast from '../../../ui/AppToast.vue';
import PageHeader from '../../../ui/PageHeader.vue';
import { appStatus, dismissToast, showToast, toast } from '../../../ui/triage.ts';
import { createAppRouter } from '../../../ui/router.ts';
import { createMemoryHistory } from 'vue-router';
import { mountApp, stubFetch } from './helpers.ts';

const counts = { inbox: 7, unread: 5, starred: 2, started: 0, applied: 3, archived: 1 };

beforeEach(() => { appStatus.value = null; resetAgentStream(); });
afterEach(() => { resetAgentStream(); vi.unstubAllGlobals(); dismissToast(); vi.useRealTimers(); });

test('AppIcon draws the named inline SVG and fills it on request', () => {
  const plain = mount(AppIcon, { props: { name: 'star' } });
  expect(plain.find('svg.ico').attributes('aria-hidden')).toBe('true');
  expect(plain.find('svg').attributes('viewBox')).toBe('0 0 24 24');
  expect(plain.find('svg path').exists()).toBe(true);
  expect(plain.find('svg').classes()).not.toContain('fill');
  expect(mount(AppIcon, { props: { name: 'star', fill: true } }).find('svg').classes()).toContain('fill');
});

test('the sidebar brand links home to the Inbox', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/jobs': { jobs: [] } });
  const { wrapper, router } = await mountApp('/profile');
  const brand = wrapper.find('a.brand');
  expect(brand.text()).toContain('job-finder');
  expect(brand.attributes('href')).toBe('/inbox');
  await brand.trigger('click');
  await flushPromises();
  expect(router.currentRoute.value.path).toBe('/inbox');
});

test('every sidebar item has an icon, Triage items a tabular count, and Runs links to its page', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  const items = wrapper.findAll('nav .nav-item');
  expect(items).toHaveLength(10);
  for (const item of items) expect(item.find('svg.ico').exists()).toBe(true);
  expect(wrapper.findAll('nav .nav-count.num').map(count => count.text())).toEqual(['7', '5', '2', '0', '3', '1']);
  const runs = items.at(-1)!;
  expect(runs.text()).toBe('Runs / Queue');
  expect(runs.attributes('href')).toBe('/runs');
  expect(runs.attributes('aria-disabled')).toBeUndefined();
});

test('the sidebar footer names the app and its environment and shows the live status with a link to the Profile', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/status': { environment: 'prod', promptsInUse: 2, profileInUse: 'Staff engineer', totalJobs: 2431 }, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  const foot = wrapper.find('.sidebar-foot');
  expect(foot.find('strong').text()).toBe('job-finder · prod');
  expect(foot.text()).toContain('2 Prompts in use · Staff engineer · 2431 Jobs');
  const link = foot.find('a');
  expect(link.text()).toBe('Staff engineer');
  expect(link.attributes('href')).toBe('/candidate');
});

test('the sidebar footer uses singular words and says when there is no Profile', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/status': { environment: 'local', promptsInUse: 1, profileInUse: null, totalJobs: 1 }, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.sidebar-foot').text()).toContain('1 Prompt in use · no profile · 1 Job');
});

test('the sidebar footer keeps the app name when the status cannot load', async () => {
  stubFetch({ '/api/jobs/counts': counts, '/api/jobs': { jobs: [] } });
  const { wrapper } = await mountApp('/inbox');
  const foot = wrapper.find('.sidebar-foot');
  expect(foot.find('strong').text()).toBe('job-finder');
  expect(foot.text()).not.toContain('Prompts in use');
});

test('PageHeader renders a breadcrumb that links back to its view', async () => {
  const router = createAppRouter(createMemoryHistory());
  await router.push('/inbox');
  const wrapper = mount(PageHeader, {
    props: { title: 'Engineer', crumbLabel: 'Inbox', crumbTo: '/inbox' }, slots: { default: 'Example · Remote' },
    global: { plugins: [router] },
  });
  const crumbs = wrapper.findAll('h1 .crumb');
  expect(crumbs[0]!.element.tagName).toBe('A');
  expect(crumbs[0]!.attributes('href')).toBe('/inbox');
  expect(crumbs[0]!.text()).toBe('Inbox');
  expect(crumbs[1]!.text()).toBe('/');
  expect(wrapper.find('h1').text()).toBe('Inbox / Engineer');
  expect(wrapper.text()).toContain('Example · Remote');
});

test('PageHeader without a breadcrumb shows only the title', () => {
  const wrapper = mount(PageHeader, { props: { title: 'Inbox' } });
  expect(wrapper.find('.crumb').exists()).toBe(false);
  expect(wrapper.find('h1').text()).toBe('Inbox');
});

test('a status toast shows its icon and message without an Undo button', async () => {
  const wrapper = mount(AppToast);
  showToast('user', 'Profile switched to old.md');
  await flushPromises();
  expect(wrapper.find('.toast svg.ico').exists()).toBe(true);
  expect(wrapper.find('.toast .msg').text()).toBe('Profile switched to old.md');
  expect(wrapper.find('.toast button.undo').exists()).toBe(false);
  await wrapper.find('.toast button.x').trigger('click');
  expect(wrapper.find('.toast').exists()).toBe(false);
});

test('an Undo toast runs its undo once and closes', async () => {
  const undo = vi.fn(async () => {});
  const wrapper = mount(AppToast);
  showToast('archive', 'Archived Engineer', undo);
  await flushPromises();
  await wrapper.find('.toast button.undo').trigger('click');
  await flushPromises();
  expect(undo).toHaveBeenCalledOnce();
  expect(toast.value).toBeNull();
});

test('a toast dismisses itself after six seconds', async () => {
  vi.useFakeTimers();
  showToast('check', 'Done');
  vi.advanceTimersByTime(5999);
  expect(toast.value).not.toBeNull();
  vi.advanceTimersByTime(1);
  expect(toast.value).toBeNull();
});

test('the sidebar hides the Browser Agent widget when disconnected and shows green connected status with Disconnect when connected', async () => {
  const calls = stubFetch({
    '/api/jobs/counts': counts,
    '/api/jobs': { jobs: [] },
    '/api/agent/disconnect': { ok: true },
  });
  const { wrapper } = await mountApp('/inbox');
  expect(wrapper.find('.sidebar-agent').exists()).toBe(false);

  agentStatus.value = { status: 'connected', name: 'Codex', connectedAt: '2026-11-24T20:01:00.000Z' };
  await flushPromises();
  const named = wrapper.get('.sidebar-agent.is-connected');
  expect(named.find('.sidebar-agent-dot').exists()).toBe(true);
  expect(named.text()).toContain('Codex');
  expect(named.get('button').text()).toBe('Disconnect');

  agentStatus.value = { status: 'connected', name: null, connectedAt: '2026-11-24T20:01:00.000Z' };
  await flushPromises();
  const connected = wrapper.get('.sidebar-agent.is-connected');
  expect(connected.find('.sidebar-agent-dot').exists()).toBe(true);
  expect(connected.text()).toContain('Browser agent');
  expect(connected.get('button').text()).toBe('Disconnect');
  await connected.get('button').trigger('click');
  await flushPromises();
  expect(calls.filter(call => call.url === '/api/agent/disconnect' && call.init?.method === 'POST')).toHaveLength(1);
});

test('AppLayout shows an app-wide banner linking to /pipeline when the Pipeline is disabled and hides it when enabled', async () => {
  stubFetch({
    '/api/jobs/counts': counts,
    '/api/status': {
      environment: 'local', promptsInUse: 0, profileInUse: null, totalJobs: 3,
      pipelineEnabled: false, pipelineMissingBindings: ['Description Check Prompt', 'Final Score Prompt'],
    },
    '/api/jobs': { jobs: [] },
  });
  const { wrapper } = await mountApp('/inbox');
  const banner = wrapper.get('.pipeline-banner');
  expect(banner.text()).toContain('Pipeline disabled');
  expect(banner.text()).toContain('Description Check Prompt, Final Score Prompt');
  expect(banner.get('a').attributes('href')).toBe('/pipeline');

  appStatus.value = { environment: 'local', promptsInUse: 1, profileInUse: null, totalJobs: 3, pipelineEnabled: true, pipelineMissingBindings: [] };
  await flushPromises();
  expect(wrapper.find('.pipeline-banner').exists()).toBe(false);
});
