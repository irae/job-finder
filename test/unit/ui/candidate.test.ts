// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

enableAutoUnmount(afterEach);
afterEach(() => vi.unstubAllGlobals());

const doc = (id: number, kind: string, title: string, markdown: string, inUse = false) => ({
  id, kind, title, markdown, createdDate: '2026-11-01T10:00:00.000Z', savedDate: `2026-11-0${id}T10:00:00.000Z`, archivedDate: null, inUse,
});
const profiles = [doc(1, 'profile', 'Manager', '# Manager\n\nLeads teams'), doc(2, 'profile', 'Staff engineer', '# Jane Doe\n\nEngineer', true)];
const preferences = [doc(3, 'preferences', 'Remote', '# Pay\n\nUSD 150k', true)];

function documents(lists: { profile?: unknown[]; preferences?: unknown[] } = {}, extra: Record<string, unknown> = {}) {
  return stubFetch({
    '/api/candidate/documents?kind=profile': { documents: lists.profile ?? profiles },
    '/api/candidate/documents?kind=preferences': { documents: lists.preferences ?? preferences },
    ...extra,
  });
}

const buttons = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper']) =>
  wrapper.findAll('.candidate-bar button').map(button => [button.text(), button.attributes('disabled') !== undefined]);
const clickButton = async (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper'], text: string) => {
  const button = wrapper.findAll('#candidate-panel button').find(button => button.text() === text);
  if (!button) throw new Error(`No ${text} button`);
  await button.trigger('click');
  await flushPromises();
};
const tab = async (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper'], name: string) => {
  await wrapper.findAll('[role="tab"]').find(tab => tab.text() === name)!.trigger('click');
  await flushPromises();
};

test('the Candidate page opens on the in-use Profile, rendered as Markdown without active HTML, with the actions beside the picker', async () => {
  documents({ profile: [profiles[0], { ...profiles[1], markdown: '# Jane Doe\n\nEngineer <img src=x onerror="alert(1)"> <script>x</script>' }] });
  const { wrapper } = await mountApp('/candidate');
  expect(wrapper.find('h1').text()).toBe('Candidate');
  expect(wrapper.findAll('[role="tab"]').map(tab => [tab.text(), tab.attributes('aria-selected')]))
    .toEqual([['Profile', 'true'], ['Candidate Preferences', 'false'], ['Candidate files', 'false']]);
  expect(wrapper.text()).toContain('Saving or switching the in-use Profile makes Judgments from Prompts that use <Profile> Stale.');
  const select = wrapper.get('.candidate-bar select');
  expect(select.findAll('option').map(option => option.text())).toEqual(['Manager', 'Staff engineer (in use)']);
  expect((select.element as HTMLSelectElement).value).toBe('2');
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', true]]);
  const content = wrapper.get('.candidate-document .description-text');
  expect(content.get('h1').text()).toBe('Jane Doe');
  expect(content.find('img').exists()).toBe(false);
  expect(content.find('script').exists()).toBe(false);
  expect(wrapper.find('textarea').exists()).toBe(false);
  expect(wrapper.find('button[title="Refresh"]').exists()).toBe(false);
});

test('the Candidate files tab lists the Candidate files', async () => {
  documents({}, { '/api/candidate/files': { files: [{ name: 'CV.pdf', size: 2048, uploadedAt: '2026-11-25T13:04:00.000Z' }] } });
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
  documents();
  const { wrapper, router } = await mountApp('/profile');
  expect(router.currentRoute.value.path).toBe('/candidate');
  const item = wrapper.get('.nav-item[href="/candidate"]');
  expect(item.text()).toBe('Candidate');
  expect(item.attributes('aria-current')).toBe('page');
});

test('the picker shows another document and Use in Judgments puts it in use', async () => {
  let inUse = 2;
  const calls = documents({}, {
    '/api/candidate/documents?kind=profile': () => ({ documents: profiles.map(document => ({ ...document, inUse: document.id === inUse })) }),
    '/api/candidate/documents/1/use': () => { inUse = 1; return { ...profiles[0], inUse: true }; },
    '/api/status': () => ({ environment: 'local', promptsInUse: 1, profileInUse: inUse === 1 ? 'Manager' : 'Staff engineer', totalJobs: 1 }),
  });
  const { wrapper } = await mountApp('/candidate');
  await wrapper.get('.candidate-bar select').setValue('1');
  await flushPromises();
  expect(wrapper.get('.candidate-document h1').text()).toBe('Manager');
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', false]]);
  await clickButton(wrapper, 'Use in Judgments');
  const post = calls.find(call => call.url === '/api/candidate/documents/1/use')!;
  expect(post.init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect(wrapper.get('.candidate-bar select').findAll('option').map(option => option.text())).toEqual(['Manager (in use)', 'Staff engineer']);
  expect(wrapper.get('[role="status"]').text()).toContain('Manager is now the Profile in use.');
  expect(wrapper.get('.sidebar-foot a[href="/candidate"]').text()).toBe('Manager');
});

test('Edit shows the title and Markdown in a monospace editor and disables the picker and other actions until Discard changes', async () => {
  documents();
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'Edit');
  expect((wrapper.get('.candidate-editor input').element as HTMLInputElement).value).toBe('Staff engineer');
  const textarea = wrapper.get('.candidate-editor textarea');
  expect((textarea.element as HTMLTextAreaElement).value).toBe('# Jane Doe\n\nEngineer');
  expect(textarea.classes()).toContain('candidate-markdown');
  expect(wrapper.find('.candidate-document .description-text').exists()).toBe(false);
  expect(wrapper.get('.candidate-bar select').attributes('disabled')).toBeDefined();
  expect(buttons(wrapper)).toEqual([['Edit', true], ['New', true], ['Use in Judgments', true]]);
  expect(wrapper.findAll('.candidate-editor button').map(button => button.text())).toEqual(['Save', 'Discard changes']);

  await textarea.setValue(' \n');
  expect(wrapper.get('.candidate-editor button').attributes('disabled')).toBeDefined();
  await textarea.setValue('# Jane Doe');
  await wrapper.get('.candidate-editor input').setValue(' ');
  expect(wrapper.get('.candidate-editor button').attributes('disabled')).toBeDefined();

  await clickButton(wrapper, 'Discard changes');
  expect(wrapper.find('textarea').exists()).toBe(false);
  expect(wrapper.get('.candidate-document h1').text()).toBe('Jane Doe');
  expect(wrapper.get('.candidate-bar select').attributes('disabled')).toBeUndefined();
});

test('Save sends the title, Markdown and last saved date, then shows the saved document', async () => {
  let saved = profiles[1]!;
  const calls = documents({}, {
    '/api/candidate/documents?kind=profile': () => ({ documents: [profiles[0], saved] }),
    '/api/candidate/documents/2': (init?: RequestInit) => {
      const body = JSON.parse(init!.body as string);
      return saved = { ...saved, title: body.title, markdown: body.markdown, savedDate: '2026-11-20T10:00:00.000Z' };
    },
  });
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'Edit');
  await wrapper.get('.candidate-editor input').setValue('Staff engineer v2');
  await wrapper.get('.candidate-editor textarea').setValue('# Jane Doe\n\nPrincipal');
  await clickButton(wrapper, 'Save');
  const put = calls.find(call => call.init?.method === 'PUT')!;
  expect(put.url).toBe('/api/candidate/documents/2');
  expect(JSON.parse(put.init!.body as string)).toEqual({ title: 'Staff engineer v2', markdown: '# Jane Doe\n\nPrincipal', lastSavedDate: '2026-11-02T10:00:00.000Z' });
  expect(wrapper.find('textarea').exists()).toBe(false);
  expect(wrapper.get('.candidate-document p').text()).toBe('Principal');
  expect(wrapper.get('.candidate-bar select').findAll('option').map(option => option.text())).toEqual(['Manager', 'Staff engineer v2 (in use)']);
  expect(wrapper.get('[role="status"]').text()).toContain('Saved Staff engineer v2.');
});

test('a save refused as changed elsewhere shows the message and keeps the draft', async () => {
  documents({}, {
    '/api/candidate/documents/2': new Response(JSON.stringify({ error: 'Changed elsewhere, reload to see the latest version' }), { status: 409 }),
  });
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'Edit');
  await wrapper.get('.candidate-editor textarea').setValue('My draft');
  await clickButton(wrapper, 'Save');
  expect(wrapper.get('[role="alert"]').text()).toBe('Changed elsewhere, reload to see the latest version');
  expect((wrapper.get('.candidate-editor textarea').element as HTMLTextAreaElement).value).toBe('My draft');
});

test('New opens a copy of the shown document, which exists only once saved', async () => {
  const calls = documents({}, {
    '/api/candidate/documents': (init?: RequestInit) => ({ ...doc(9, 'profile', '', ''), ...JSON.parse(init!.body as string) }),
  });
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'New');
  expect((wrapper.get('.candidate-editor input').element as HTMLInputElement).value).toBe('Copy of Staff engineer');
  expect((wrapper.get('.candidate-editor textarea').element as HTMLTextAreaElement).value).toBe('# Jane Doe\n\nEngineer');
  await clickButton(wrapper, 'Discard changes');
  expect(calls.filter(call => call.init?.method)).toEqual([]);
  expect(wrapper.get('.candidate-document h1').text()).toBe('Jane Doe');

  await clickButton(wrapper, 'New');
  await clickButton(wrapper, 'Save');
  const post = calls.find(call => call.init?.method === 'POST')!;
  expect(post.url).toBe('/api/candidate/documents');
  expect(JSON.parse(post.init!.body as string)).toEqual({ kind: 'profile', title: 'Copy of Staff engineer', markdown: '# Jane Doe\n\nEngineer' });
});

test('an empty tab says there is no document yet and New opens a blank editor', async () => {
  documents({ profile: [], preferences: [] });
  const { wrapper } = await mountApp('/candidate');
  expect(wrapper.get('#candidate-panel').text()).toContain('No Profile yet');
  expect(wrapper.find('.candidate-bar select').exists()).toBe(false);
  expect(buttons(wrapper)).toEqual([['New', false]]);
  await clickButton(wrapper, 'New');
  expect((wrapper.get('.candidate-editor input').element as HTMLInputElement).value).toBe('');
  expect((wrapper.get('.candidate-editor textarea').element as HTMLTextAreaElement).value).toBe('');
  expect(wrapper.get('.candidate-editor button').attributes('disabled')).toBeDefined();
  await tab(wrapper, 'Candidate Preferences');
  expect(wrapper.get('#candidate-panel').text()).toContain('No Candidate Preferences yet');
  expect(wrapper.text()).toContain('Saving or switching the in-use Candidate Preferences makes Judgments from Prompts that use <CandidatePreferences> Stale.');
});

test('a draft survives switching between the Candidate tabs', async () => {
  documents();
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'Edit');
  await wrapper.get('.candidate-editor textarea').setValue('Draft Profile');
  await tab(wrapper, 'Candidate Preferences');
  expect(wrapper.get('.candidate-document h1').text()).toBe('Pay');
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', true]]);
  await tab(wrapper, 'Candidate files');
  expect(wrapper.find('.candidate-bar').exists()).toBe(false);
  await tab(wrapper, 'Profile');
  expect((wrapper.get('.candidate-editor textarea').element as HTMLTextAreaElement).value).toBe('Draft Profile');
});

test('leaving or reloading the page with a draft asks first', async () => {
  documents();
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const { wrapper, router } = await mountApp('/candidate');
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(unload()).toBe(false);
  await router.push('/runs');
  expect(router.currentRoute.value.path).toBe('/runs');
  expect(confirm).not.toHaveBeenCalled();

  await router.push('/candidate');
  await flushPromises();
  await clickButton(wrapper, 'Edit');
  expect(unload()).toBe(true);
  await router.push('/runs');
  expect(confirm).toHaveBeenCalledOnce();
  expect(router.currentRoute.value.path).toBe('/candidate');
  confirm.mockReturnValue(true);
  await router.push('/runs');
  expect(router.currentRoute.value.path).toBe('/runs');
  expect(unload()).toBe(false);
});

test('a failed load says so', async () => {
  stubFetch({});
  expect((await mountApp('/candidate')).wrapper.get('[role="alert"]').text()).toBe('Could not load the Profiles');
});
