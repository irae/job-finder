// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import CandidateFilesTab from '../../../ui/CandidateFilesTab.vue';
import { stubFetch } from './helpers.ts';

const timezone = process.env.TZ;
beforeEach(() => { process.env.TZ = 'America/Sao_Paulo'; });
afterEach(() => {
  process.env.TZ = timezone;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const files = [
  { name: 'CV.pdf', size: 1_572_864, uploadedAt: '2026-11-25T13:04:00.000Z' },
  { name: 'Cover letter.pdf', size: 20_480, uploadedAt: '2026-11-20T10:00:00.000Z' },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function mountTab() {
  const wrapper = mount(CandidateFilesTab, { attachTo: document.body });
  await flushPromises();
  return wrapper;
}

async function choose(wrapper: VueWrapper, chosen: File[]) {
  const input = wrapper.get('input[type="file"]');
  Object.defineProperty(input.element, 'files', { value: chosen, configurable: true });
  await input.trigger('change');
  await flushPromises();
}

const resultRows = (wrapper: VueWrapper) => wrapper.findAll('.upload-results li')
  .map(item => [item.get('.result-message').text(), ...item.findAll('button').map(button => `[${button.text()}]`)].join(' '));

test('lists Candidate files newest first with size, local upload time and an inline open link in a new tab', async () => {
  stubFetch({ '/api/candidate/files': { files } });
  const wrapper = await mountTab();
  const rows = wrapper.findAll('tbody tr');
  expect(rows.map(row => row.findAll('td').slice(0, 3).map(cell => cell.text()))).toEqual([
    ['CV.pdf (opens in a new tab)', '1.5 MB', 'Nov 25, 2026, 10:04'],
    ['Cover letter.pdf (opens in a new tab)', '20 KB', 'Nov 20, 2026, 07:00'],
  ]);
  const link = rows[1]!.get('a');
  expect(link.attributes('href')).toBe('/api/candidate/files/Cover%20letter.pdf');
  expect(link.attributes('target')).toBe('_blank');
  expect(link.attributes('rel')).toBe('noopener');
  expect(rows[0]!.get('time').attributes('datetime')).toBe('2026-11-25T13:04:00.000Z');
  const input = wrapper.get('input[type="file"]');
  expect(input.attributes('multiple')).toBeDefined();
  expect(input.attributes('accept')).toBe('.pdf,application/pdf');
});

test('says there are no Candidate files yet', async () => {
  stubFetch({ '/api/candidate/files': { files: [] } });
  const wrapper = await mountTab();
  expect(wrapper.find('table').exists()).toBe(false);
  expect(wrapper.text()).toContain('No Candidate files yet.');
});

test('uploads a multi-file selection one file at a time and reports each result', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-28T12:05:09Z'));
  let listed: typeof files = [];
  const calls = stubFetch({
    '/api/candidate/files?': (init?: RequestInit) => {
      const name = (init?.body as File).name;
      if (name === 'notes.txt') return json({ error: 'Only .pdf files can be uploaded' }, 400);
      if (name === 'huge.pdf') return json({ error: 'Candidate files are limited to 10 MB' }, 413);
      const saved = name === 'Résumé: final.pdf' ? 'Résumé- final.pdf' : name;
      listed = [{ name: saved, size: 9, uploadedAt: '2026-11-28T12:05:09.000Z' }, ...listed];
      return json({ file: listed[0], clashesWith: null }, 201);
    },
    '/api/candidate/files': () => ({ files: listed }),
  });
  const wrapper = await mountTab();
  await choose(wrapper, [
    new File(['%PDF-1'], 'cv.pdf', { type: 'application/pdf' }),
    new File(['hello'], 'notes.txt', { type: 'text/plain' }),
    new File(['%PDF-1'], 'huge.pdf'),
    new File(['%PDF-1'], 'Résumé: final.pdf'),
  ]);
  const uploads = calls.filter(call => call.init?.method === 'POST');
  expect(uploads.map(call => new URL(call.url, 'http://x').searchParams.get('name'))).toEqual(['cv.pdf', 'notes.txt', 'huge.pdf', 'Résumé: final.pdf']);
  expect(new URL(uploads[0]!.url, 'http://x').searchParams.get('localTime')).toBe('2026-11-28T09:05:09');
  expect(uploads[2]!.init?.headers).toEqual({ 'content-type': 'application/pdf' });
  expect(resultRows(wrapper)).toEqual([
    'cv.pdf: Uploaded.',
    'notes.txt: Only .pdf files can be uploaded',
    'huge.pdf: Candidate files are limited to 10 MB',
    'Résumé: final.pdf: Uploaded as Résumé- final.pdf.',
  ]);
  expect(wrapper.findAll('tbody tr a').map(link => link.text())).toEqual([
    'Résumé- final.pdf (opens in a new tab)', 'cv.pdf (opens in a new tab)',
  ]);
});

test('asks Replace or Keep both for each clashing upload', async () => {
  let listed = [...files];
  const calls = stubFetch({
    '/api/candidate/files/replace': (init?: RequestInit) => {
      const { name, original } = JSON.parse(String(init?.body)) as { name: string; original: string };
      listed = listed.filter(file => file.name !== name).map(file => file.name === original ? { ...file, size: 1 } : file);
      return { file: listed.find(file => file.name === original) };
    },
    '/api/candidate/files?': (init?: RequestInit) => {
      const name = (init?.body as File).name;
      const original = name === 'cv.pdf' ? 'CV.pdf' : 'Cover letter.pdf';
      const saved = { name: `${name.slice(0, -4)} (2026-11-28T09-05-09).pdf`, size: 2, uploadedAt: '2026-11-28T12:05:09.000Z' };
      listed = [saved, ...listed];
      return json({ file: saved, clashesWith: original }, 201);
    },
    '/api/candidate/files': () => ({ files: listed }),
  });
  const wrapper = await mountTab();
  await choose(wrapper, [new File(['%PDF-1'], 'cv.pdf'), new File(['%PDF-1'], 'Cover letter.pdf')]);
  expect(resultRows(wrapper)).toEqual([
    'cv.pdf: CV.pdf already exists. Saved as cv (2026-11-28T09-05-09).pdf. [Replace] [Keep both]',
    'Cover letter.pdf: Cover letter.pdf already exists. Saved as Cover letter (2026-11-28T09-05-09).pdf. [Replace] [Keep both]',
  ]);
  const items = wrapper.findAll('.upload-results li');
  await items[0]!.get('button.replace').trigger('click');
  await flushPromises();
  const replace = calls.find(call => call.url === '/api/candidate/files/replace')!;
  expect(replace.init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
  expect(JSON.parse(String(replace.init?.body))).toEqual({ name: 'cv (2026-11-28T09-05-09).pdf', original: 'CV.pdf' });
  await wrapper.findAll('.upload-results li')[1]!.get('button.keep-both').trigger('click');
  await flushPromises();
  expect(resultRows(wrapper)).toEqual([
    'cv.pdf: Replaced CV.pdf.',
    'Cover letter.pdf: Kept both Cover letter.pdf and Cover letter (2026-11-28T09-05-09).pdf.',
  ]);
  expect(calls.filter(call => call.url === '/api/candidate/files/replace')).toHaveLength(1);
  expect(wrapper.findAll('tbody tr a').map(link => link.text().replace(' (opens in a new tab)', ''))).toEqual([
    'Cover letter (2026-11-28T09-05-09).pdf', 'CV.pdf', 'Cover letter.pdf',
  ]);
});

test('a new upload keeps the unresolved Replace or Keep both choices from the last one', async () => {
  stubFetch({
    '/api/candidate/files?': (init?: RequestInit) => {
      const name = (init?.body as File).name;
      if (name === 'cv.pdf') return json({ file: { name: 'cv (2026-11-28T09-05-09).pdf', size: 2, uploadedAt: '2026-11-28T12:05:09.000Z' }, clashesWith: 'CV.pdf' }, 201);
      return json({ file: { name, size: 2, uploadedAt: '2026-11-28T12:06:00.000Z' }, clashesWith: null }, 201);
    },
    '/api/candidate/files': { files },
  });
  const wrapper = await mountTab();
  await choose(wrapper, [new File(['%PDF-1'], 'cv.pdf'), new File(['%PDF-1'], 'first.pdf')]);
  await choose(wrapper, [new File(['%PDF-1'], 'second.pdf')]);
  expect(resultRows(wrapper)).toEqual([
    'cv.pdf: CV.pdf already exists. Saved as cv (2026-11-28T09-05-09).pdf. [Replace] [Keep both]',
    'second.pdf: Uploaded.',
  ]);
});

test('a failed Replace keeps the choice open and says why', async () => {
  stubFetch({
    '/api/candidate/files/replace': json({ error: 'Candidate file not found' }, 404),
    '/api/candidate/files?': json({ file: { name: 'cv (2026-11-28T09-05-09).pdf', size: 2, uploadedAt: '2026-11-28T12:05:09.000Z' }, clashesWith: 'CV.pdf' }, 201),
    '/api/candidate/files': { files },
  });
  const wrapper = await mountTab();
  await choose(wrapper, [new File(['%PDF-1'], 'cv.pdf')]);
  await wrapper.get('.upload-results button.replace').trigger('click');
  await flushPromises();
  expect(resultRows(wrapper)).toEqual([
    'cv.pdf: CV.pdf already exists. Saved as cv (2026-11-28T09-05-09).pdf. Candidate file not found [Replace] [Keep both]',
  ]);
});

test('deletes a file only after a confirmation naming it', async () => {
  let listed = [...files];
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const calls = stubFetch({
    '/api/candidate/files/': (init?: RequestInit) => {
      if (init?.method !== 'DELETE') return json({ error: 'Not found' }, 404);
      listed = listed.filter(file => file.name !== 'Cover letter.pdf');
      return { deleted: 'Cover letter.pdf' };
    },
    '/api/candidate/files': () => ({ files: listed }),
  });
  const wrapper = await mountTab();
  const button = wrapper.findAll('tbody tr')[1]!.get('button');
  expect(button.text()).toBe('Delete');
  await button.trigger('click');
  await flushPromises();
  expect(confirm).toHaveBeenCalledWith('Delete Cover letter.pdf? This cannot be undone.');
  expect(calls.some(call => call.init?.method === 'DELETE')).toBe(false);
  confirm.mockReturnValue(true);
  await button.trigger('click');
  await flushPromises();
  expect(calls.find(call => call.init?.method === 'DELETE')!.url).toBe('/api/candidate/files/Cover%20letter.pdf');
  expect(wrapper.findAll('tbody tr')).toHaveLength(1);
});

test('reports a failed delete', async () => {
  vi.stubGlobal('confirm', () => true);
  stubFetch({
    '/api/candidate/files/': json({ error: 'Candidate file not found' }, 404),
    '/api/candidate/files': { files },
  });
  const wrapper = await mountTab();
  await wrapper.get('tbody tr button').trigger('click');
  await flushPromises();
  expect(wrapper.get('[role="alert"]').text()).toBe('Candidate file not found');
  expect(wrapper.findAll('tbody tr')).toHaveLength(2);
});
