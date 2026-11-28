// @vitest-environment happy-dom
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

afterEach(() => vi.unstubAllGlobals());

const profile = { files: ['new.md', 'old/profile1.md'], selected: 'new.md', content: '# Jane Doe\n\nEngineer' };
const preferences = { files: profile.files, selected: null, path: '/srv/data/preferences.md', content: '# Pay\n\nUSD 150k' };

test('the Candidate page opens on the Profile tab with the selected Profile as rendered Markdown and no editor', async () => {
  stubFetch({ '/api/profile': profile, '/api/candidate/preferences': preferences });
  const { wrapper } = await mountApp('/candidate');
  expect(wrapper.find('h1').text()).toBe('Candidate');
  expect(wrapper.findAll('[role="tab"]').map(tab => [tab.text(), tab.attributes('aria-selected')]))
    .toEqual([['Profile', 'true'], ['Candidate Preferences', 'false'], ['Candidate files', 'false']]);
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
  expect(wrapper.findAll('main button').map(button => button.text() || button.attributes('title')))
    .toEqual(['Profile', 'Candidate Preferences', 'Candidate files', 'Refresh']);
});

test('the Candidate files tab lists the Candidate files', async () => {
  stubFetch({
    '/api/profile': profile,
    '/api/candidate/preferences': preferences,
    '/api/candidate/files': { files: [{ name: 'CV.pdf', size: 2048, uploadedAt: '2026-11-25T13:04:00.000Z' }] },
  });
  const { wrapper } = await mountApp('/candidate');
  await wrapper.get('#candidate-tab-files').trigger('click');
  await flushPromises();
  expect(wrapper.findAll('[role="tab"]').map(tab => tab.attributes('aria-selected'))).toEqual(['false', 'false', 'true']);
  expect(wrapper.get('#candidate-panel').attributes('aria-labelledby')).toBe('candidate-tab-files');
  expect(wrapper.get('.candidate-files .panel-title').text()).toBe('candidate files');
  expect(wrapper.get('tbody a').attributes('href')).toBe('/api/candidate/files/CV.pdf');
  expect(wrapper.text()).toContain('PDFs the Browser Agent can attach to applications.');
});

test('the Profile route and the sidebar Candidate item land on the Candidate page', async () => {
  stubFetch({ '/api/profile': profile, '/api/candidate/preferences': preferences });
  const { wrapper, router } = await mountApp('/candidate');
  expect(router.currentRoute.value.path).toBe('/candidate');
  const item = wrapper.get('.nav-item[href="/candidate"]');
  expect(item.text()).toBe('Candidate');
  expect(item.attributes('aria-current')).toBe('page');
});

test('the Candidate Preferences tab renders the file as read-only Markdown without active HTML', async () => {
  stubFetch({ '/api/profile': profile, '/api/candidate/preferences': {
    ...preferences, path: '/srv/data/preferences.md', content: '# Pay\n\nUSD 150k <img src=x onerror="alert(1)"> <script>alert(2)</script>',
  } });
  const { wrapper } = await mountApp('/candidate');
  await wrapper.get('[role="tab"]:nth-child(2)').trigger('click');
  expect(wrapper.findAll('[role="tab"]').map(tab => tab.attributes('aria-selected'))).toEqual(['false', 'true', 'false']);
  expect(wrapper.findAll('select')).toHaveLength(1);
  const panels = wrapper.findAll('section.panel');
  expect(panels.map(panel => panel.get('.panel-title').text())).toEqual(['candidate preferences', 'content']);
  expect(panels[0]!.findAll('option').slice(1).map(option => option.text())).toEqual(profile.files);
  expect(panels[0]!.get('.path').text()).toBe('/srv/data/preferences.md');
  const content = panels[1]!.get('.description-text');
  expect(content.get('h1').text()).toBe('Pay');
  expect(content.find('img').exists()).toBe(false);
  expect(content.find('script').exists()).toBe(false);
  expect(content.text()).toContain('<img src=x onerror="alert(1)">');
  expect(wrapper.find('textarea').exists()).toBe(false);
});

test('the Candidate Preferences tab says where to put the file when it is absent or blank', async () => {
  for (const [content, said] of [[null, 'No Candidate Preferences file.'], [' \n', 'The Candidate Preferences file is blank.']] as const) {
    stubFetch({ '/api/profile': profile, '/api/candidate/preferences': { ...preferences, content } });
    const { wrapper } = await mountApp('/candidate');
    await wrapper.get('[role="tab"]:nth-child(2)').trigger('click');
    expect(wrapper.text()).toContain(said);
    expect(wrapper.text()).toContain('Add your preferences as Markdown in /srv/data/preferences.md, then Refresh.');
    expect(wrapper.find('.profile-content').exists()).toBe(false);
  }
});

test('Refresh re-reads both Candidate documents and updates the sidebar', async () => {
  let selected = 'new.md';
  const calls = stubFetch({
    '/api/profile': profile,
    '/api/candidate/preferences': preferences,
    '/api/candidate/refresh': () => ({
      profile: { ...profile, files: ['old/profile1.md', 'new.md'], selected: selected = 'old/profile1.md', content: 'Replaced résumé' },
      preferences: { ...preferences, content: 'Replaced preferences' },
    }),
    '/api/status': () => ({ promptsInUse: 1, selectedProfile: selected, totalJobs: 3 }),
  });
  const { wrapper } = await mountApp('/candidate');
  const refresh = wrapper.get('button[title="Refresh"]');
  expect(refresh.text()).toBe('');
  expect(refresh.attributes('aria-label')).toBe('Refresh');
  expect(refresh.find('svg.ico').exists()).toBe(true);
  await refresh.trigger('click');
  await flushPromises();
  const post = calls.find(call => call.url === '/api/candidate/refresh')!;
  expect(post.init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect(wrapper.get('.profile-content .description-text').text()).toBe('Replaced résumé');
  expect(wrapper.get('.sidebar-foot a[href="/candidate"]').text()).toBe('old/profile1.md');
  await wrapper.get('[role="tab"]:nth-child(2)').trigger('click');
  expect(wrapper.get('.profile-content .description-text').text()).toBe('Replaced preferences');
  expect(wrapper.get('[role="status"]').text()).toContain('Reloaded the Profile and Candidate Preferences');
});

test('Refresh reports a failure and keeps the documents already shown', async () => {
  stubFetch({
    '/api/profile': profile,
    '/api/candidate/preferences': preferences,
    '/api/candidate/refresh': new Response(JSON.stringify({ error: 'Timed out after 5 seconds reading x. Try again.' }), { status: 503 }),
  });
  const { wrapper } = await mountApp('/candidate');
  await wrapper.get('button[title="Refresh"]').trigger('click');
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toBe('Timed out after 5 seconds reading x. Try again.');
  expect(wrapper.get('.profile-content .description-text h1').text()).toBe('Jane Doe');
});

test('the Profile tab switches Profile on selection without asking', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/profile/selected': () => ({ ...profile, selected: 'old/profile1.md', content: 'Old résumé' }),
    '/api/profile': profile,
    '/api/candidate/preferences': preferences,
  });
  const { wrapper } = await mountApp('/candidate');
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

test('the Profile tab refreshes the sidebar Profile and counts after a successful switch', async () => {
  let selected = 'new.md';
  stubFetch({
    '/api/profile': profile,
    '/api/profile/selected': () => ({ ...profile, selected: selected = 'old/profile1.md' }),
    '/api/status': () => ({ promptsInUse: 2, selectedProfile: selected, totalJobs: 8 }),
    '/api/jobs/counts': () => ({ inbox: selected === 'new.md' ? 5 : 8 }),
  });
  const { wrapper } = await mountApp('/candidate');
  const footer = wrapper.get('.sidebar-foot a[href="/candidate"]');
  const inboxCount = wrapper.get('.nav-item[href="/inbox"] .nav-count');
  expect(footer.text()).toBe('new.md');
  expect(inboxCount.text()).toBe('5');

  await wrapper.get('select').setValue('old/profile1.md');
  await flushPromises();
  await wrapper.get('[role="status"] button[aria-label="Dismiss"]').trigger('click');
  expect(footer.text()).toBe('old/profile1.md');
  expect(inboxCount.text()).toBe('8');
});

test('the Profile tab says when there is no Profile file and when loading fails', async () => {
  stubFetch({ '/api/profile': { files: [], selected: null, content: null } });
  expect((await mountApp('/candidate')).wrapper.text()).toContain('No Profile files');
  stubFetch({});
  expect((await mountApp('/candidate')).wrapper.text()).toContain('Could not load the Profile');
});

test('the Profile tab keeps the current Profile and reports a refused selection', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => init?.method === 'PUT'
    ? new Response(JSON.stringify({ error: 'Choose a Markdown file in the Profile folder' }), { status: 400 })
    : new Response(JSON.stringify(profile), { status: 200 })));
  const { wrapper } = await mountApp('/candidate');
  await wrapper.find('select').setValue('old/profile1.md');
  await flushPromises();
  expect(wrapper.text()).toContain('Choose a Markdown file in the Profile folder');
  expect(wrapper.get('.profile-bar .path').text()).toBe('data/profile/new.md · newest first');
});

