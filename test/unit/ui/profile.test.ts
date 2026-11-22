// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const profile = { files: ['new.md', 'old/profile1.md'], selected: 'new.md', content: '# Jane Doe\n\nEngineer' };

test('ProfilePage shows the selected Profile as rendered Markdown with its path and a note, and no editor', async () => {
  stubFetch({ '/api/profile': profile });
  const { wrapper } = await mountApp('/profile');
  expect(wrapper.find('h1').text()).toBe('Profile');
  const panels = wrapper.findAll('section.panel');
  expect(panels.map(panel => panel.get('.panel-title').text())).toEqual(['selected profile', 'content']);
  expect(panels[0]!.get('.profile-bar .path').text()).toBe('data/profile/new.md · newest first');
  expect(panels[0]!.get('label').text()).toMatch(/^Profile file/);
  expect(panels[0]!.find('select.input-sm').exists()).toBe(true);
  expect(panels[1]!.get('.description-text h1').text()).toBe('Jane Doe');
  expect(wrapper.findAll('select option').map(option => option.text())).toEqual(['new.md', 'old/profile1.md']);
  expect((wrapper.find('select').element as HTMLSelectElement).value).toBe('new.md');
  expect(wrapper.text()).toContain('Switching the Profile makes Judgments from Prompts that use <Profile> Stale.');
  expect(wrapper.find('textarea').exists()).toBe(false);
  expect(wrapper.find('button').exists()).toBe(false);
});

test('ProfilePage switches Profile on selection without asking', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/profile/selected': () => ({ ...profile, selected: 'old/profile1.md', content: 'Old résumé' }),
    '/api/profile': profile,
  });
  const { wrapper } = await mountApp('/profile');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  const put = calls.find(call => call.init?.method === 'PUT')!;
  expect(put.url).toBe('/api/profile/selected');
  expect(JSON.parse(put.init!.body as string)).toEqual({ path: 'old/profile1.md' });
  expect(wrapper.get('.profile-bar .path').text()).toBe('data/profile/old/profile1.md · newest first');
  expect(wrapper.get('.profile-content .description-text').text()).toBe('Old résumé');
  expect(confirm).not.toHaveBeenCalled();
  const toast = wrapper.get('[role="status"]');
  expect(toast.text()).toContain('Profile switched to old/profile1.md. Judgments from Prompts using <Profile> are now Stale.');
  await toast.get('button[aria-label="Dismiss"]').trigger('click');
});

test('ProfilePage refreshes the sidebar Profile and counts after a successful switch', async () => {
  let selected = 'new.md';
  stubFetch({
    '/api/profile': profile,
    '/api/profile/selected': () => ({ ...profile, selected: selected = 'old/profile1.md' }),
    '/api/status': () => ({ promptsInUse: 2, selectedProfile: selected, totalJobs: 8 }),
    '/api/jobs/counts': () => ({ inbox: selected === 'new.md' ? 5 : 8 }),
  });
  const { wrapper } = await mountApp('/profile');
  const footer = wrapper.get('.sidebar-foot a[href="/profile"]');
  const inboxCount = wrapper.get('.nav-item[href="/inbox"] .nav-count');
  expect(footer.text()).toBe('new.md');
  expect(inboxCount.text()).toBe('5');

  await wrapper.get('select').setValue('old/profile1.md');
  await flushPromises();
  await wrapper.get('[role="status"] button[aria-label="Dismiss"]').trigger('click');
  expect(footer.text()).toBe('old/profile1.md');
  expect(inboxCount.text()).toBe('8');
});

test('ProfilePage says when there is no Profile file and when loading fails', async () => {
  stubFetch({ '/api/profile': { files: [], selected: null, content: null } });
  expect((await mountApp('/profile')).wrapper.text()).toContain('No Profile files');
  stubFetch({});
  expect((await mountApp('/profile')).wrapper.text()).toContain('Could not load the Profile');
});

test('ProfilePage keeps the current Profile and reports a refused selection', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method === 'PUT'
    ? new Response(JSON.stringify({ error: 'Choose a Markdown file in the Profile folder' }), { status: 400 })
    : new Response(JSON.stringify(profile), { status: 200 })));
  const { wrapper } = await mountApp('/profile');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  expect(wrapper.text()).toContain('Choose a Markdown file in the Profile folder');
  expect(wrapper.get('.profile-bar .path').text()).toBe('data/profile/new.md · newest first');
});

