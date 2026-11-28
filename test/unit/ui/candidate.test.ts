// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises } from '@vue/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { mountApp, stubFetch } from './helpers.ts';

enableAutoUnmount(afterEach);
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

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
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', true], ['Archive', false]]);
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
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', false], ['Archive', false]]);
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
  expect(buttons(wrapper)).toEqual([['Edit', true], ['New', true], ['Use in Judgments', true], ['Archive', true]]);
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
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', true], ['Archive', false]]);
  await tab(wrapper, 'Candidate files');
  expect(wrapper.find('.candidate-bar').exists()).toBe(false);
  await tab(wrapper, 'Profile');
  expect((wrapper.get('.candidate-editor textarea').element as HTMLTextAreaElement).value).toBe('Draft Profile');
});

test('an unresolved upload clash survives switching between the Candidate tabs', async () => {
  documents({}, {
    '/api/candidate/files?': new Response(JSON.stringify({ file: { name: 'cv (2026-11-28T09-05-09).pdf', size: 2, uploadedAt: '2026-11-28T12:05:09.000Z' }, clashesWith: 'CV.pdf' }), { status: 201 }),
    '/api/candidate/files': { files: [] },
  });
  const { wrapper } = await mountApp('/candidate');
  await tab(wrapper, 'Candidate files');
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, 'files', { value: [new File(['%PDF-1'], 'cv.pdf')], configurable: true });
  await input.trigger('change');
  await flushPromises();
  await tab(wrapper, 'Profile');
  expect(wrapper.get('.candidate-files').attributes('style')).toContain('display: none');
  await tab(wrapper, 'Candidate files');
  expect(wrapper.get('.upload-results li').findAll('button').map(button => button.text())).toEqual(['Replace', 'Keep both']);
});

test('the editor is read-only while a save is in flight', async () => {
  let finish: (response: Response) => void = () => {};
  documents({}, {
    '/api/candidate/documents/2': () => new Promise<Response>(resolve => { finish = resolve; }),
  });
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'Edit');
  await wrapper.get('.candidate-editor textarea').setValue('Saving this');
  await clickButton(wrapper, 'Save');
  const disabled = (selector: string) => wrapper.get(selector).attributes('disabled') !== undefined;
  expect([disabled('.candidate-editor input'), disabled('.candidate-editor textarea')]).toEqual([true, true]);
  expect(wrapper.findAll('.candidate-editor button').map(button => button.attributes('disabled') !== undefined)).toEqual([true, true]);
  finish(new Response(JSON.stringify({ error: 'Changed elsewhere, reload to see the latest version' }), { status: 409 }));
  await flushPromises();
  expect([disabled('.candidate-editor input'), disabled('.candidate-editor textarea')]).toEqual([false, false]);
});

test('the Candidate page reopens on the last selected tab and falls back to Profile', async () => {
  documents({}, { '/api/candidate/files': { files: [] } });
  const first = await mountApp('/candidate');
  await tab(first.wrapper, 'Candidate Preferences');
  first.wrapper.unmount();
  const selected = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper']) =>
    wrapper.findAll('[role="tab"]').find(tab => tab.attributes('aria-selected') === 'true')!.text();
  const second = await mountApp('/candidate');
  expect(selected(second.wrapper)).toBe('Candidate Preferences');
  expect(second.wrapper.get('.candidate-document h1').text()).toBe('Pay');
  await tab(second.wrapper, 'Candidate files');
  second.wrapper.unmount();
  const third = await mountApp('/candidate');
  expect(selected(third.wrapper)).toBe('Candidate files');
  expect(third.wrapper.find('.candidate-files').exists()).toBe(true);
  third.wrapper.unmount();
  localStorage.setItem('candidate-tab', 'resume');
  expect(selected((await mountApp('/candidate')).wrapper)).toBe('Profile');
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

const archivedDoc = { ...doc(4, 'profile', 'Old CV', '# Old CV\n\nRetired'), archivedDate: '2026-11-10T10:00:00.000Z' };
const options = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper']) =>
  wrapper.get('.candidate-bar select').findAll('option').map(option => option.text());
const showArchived = (wrapper: Awaited<ReturnType<typeof mountApp>>['wrapper']) =>
  wrapper.get<HTMLInputElement>('.candidate-bar input[type="checkbox"]');

test('archived documents are hidden until Show archived is ticked on that tab, then marked with Restore instead of Archive', async () => {
  documents({ profile: [...profiles, archivedDoc], preferences: [...preferences, { ...doc(5, 'preferences', 'Onsite', 'Onsite'), archivedDate: '2026-11-10T10:00:00.000Z' }] });
  const { wrapper } = await mountApp('/candidate');
  expect(options(wrapper)).toEqual(['Manager', 'Staff engineer (in use)']);
  expect(wrapper.get('.candidate-bar label').text()).toBe('Show archived');
  expect(showArchived(wrapper).element.checked).toBe(false);

  await showArchived(wrapper).setValue(true);
  expect(options(wrapper)).toEqual(['Manager', 'Staff engineer (in use)', 'Old CV (archived)']);
  expect((wrapper.get('.candidate-bar select').element as HTMLSelectElement).value).toBe('2');
  await wrapper.get('.candidate-bar select').setValue('4');
  await flushPromises();
  expect(wrapper.get('.candidate-document h1').text()).toBe('Old CV');
  expect(buttons(wrapper)).toEqual([['Edit', false], ['New', false], ['Use in Judgments', true], ['Restore', false]]);

  await tab(wrapper, 'Candidate Preferences');
  expect(showArchived(wrapper).element.checked).toBe(false);
  expect(options(wrapper)).toEqual(['Remote (in use)']);
  await tab(wrapper, 'Profile');
  expect(showArchived(wrapper).element.checked).toBe(true);
  await showArchived(wrapper).setValue(false);
  expect(options(wrapper)).toEqual(['Manager', 'Staff engineer (in use)']);
  expect(wrapper.get('.candidate-document h1').text()).toBe('Jane Doe');
  await showArchived(wrapper).setValue(true);
  expect(wrapper.get('.candidate-document h1').text()).toBe('Jane Doe');
});

test('Show archived is offered only when a document of that kind is archived', async () => {
  documents();
  const { wrapper } = await mountApp('/candidate');
  expect(wrapper.find('.candidate-bar input[type="checkbox"]').exists()).toBe(false);
});

test('Archive hides the shown document and Restore brings it back', async () => {
  let archived: string | null = null;
  const calls = documents({}, {
    '/api/candidate/documents?kind=profile': () => ({ documents: [{ ...profiles[0], archivedDate: archived }, profiles[1]] }),
    '/api/candidate/documents/1/archive': () => ({ ...profiles[0], archivedDate: archived = '2026-11-20T10:00:00.000Z' }),
    '/api/candidate/documents/1/restore': () => ({ ...profiles[0], archivedDate: archived = null }),
  });
  const { wrapper } = await mountApp('/candidate');
  await wrapper.get('.candidate-bar select').setValue('1');
  await flushPromises();
  await clickButton(wrapper, 'Archive');
  expect(calls.find(call => call.url === '/api/candidate/documents/1/archive')!.init).toMatchObject({ method: 'POST', body: '{}' });
  expect(options(wrapper)).toEqual(['Staff engineer (in use)']);
  expect(wrapper.get('.candidate-document h1').text()).toBe('Jane Doe');
  expect(wrapper.get('[role="status"]').text()).toContain('Archived Manager.');

  await showArchived(wrapper).setValue(true);
  await wrapper.get('.candidate-bar select').setValue('1');
  await flushPromises();
  await clickButton(wrapper, 'Restore');
  expect(calls.find(call => call.url === '/api/candidate/documents/1/restore')!.init).toMatchObject({ method: 'POST', body: '{}' });
  expect(options(wrapper)).toEqual(['Manager', 'Staff engineer (in use)']);
  expect(wrapper.get('.candidate-document h1').text()).toBe('Manager');
  expect(buttons(wrapper).at(-1)).toEqual(['Archive', false]);
  expect(wrapper.get('[role="status"]').text()).toContain('Restored Manager.');
});

test('archiving the in-use document shows why it was refused', async () => {
  documents({}, {
    '/api/candidate/documents/2/archive': new Response(JSON.stringify({ error: 'Put another Profile in use before archiving Staff engineer' }), { status: 400 }),
  });
  const { wrapper } = await mountApp('/candidate');
  await clickButton(wrapper, 'Archive');
  expect(wrapper.get('[role="alert"]').text()).toBe('Put another Profile in use before archiving Staff engineer');
  expect(options(wrapper)).toEqual(['Manager', 'Staff engineer (in use)']);
});

test('Show archived is disabled while editing and off again on the next visit', async () => {
  documents({ profile: [...profiles, archivedDoc] });
  const { wrapper, router } = await mountApp('/candidate');
  await showArchived(wrapper).setValue(true);
  await clickButton(wrapper, 'Edit');
  expect(showArchived(wrapper).attributes('disabled')).toBeDefined();
  await clickButton(wrapper, 'Discard changes');
  expect(showArchived(wrapper).attributes('disabled')).toBeUndefined();

  await router.push('/runs');
  await flushPromises();
  await router.push('/candidate');
  await flushPromises();
  expect(showArchived(wrapper).element.checked).toBe(false);
  expect(options(wrapper)).toEqual(['Manager', 'Staff engineer (in use)']);
});

test('a failed load says so', async () => {
  stubFetch({});
  expect((await mountApp('/candidate')).wrapper.get('[role="alert"]').text()).toBe('Could not load the Profiles');
});
