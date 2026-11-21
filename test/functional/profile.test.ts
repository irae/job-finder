import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { testApp } from './helpers.ts';

function write(dataDir: string, path: string, content: string, seconds: number) {
  const file = join(dataDir, 'profile', path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  utimesSync(file, seconds, seconds);
}

const get = (app: { handler: Parameters<typeof inject>[0] }) => inject(app.handler, '/api/profile');
const select = (app: { handler: Parameters<typeof inject>[0] }, path: unknown) =>
  inject(app.handler, { method: 'PUT', url: '/api/profile/selected', payload: { path } });

t.test('no Profile files means no Profile', async t => {
  const app = testApp(t);
  t.same((await get(app)).json(), { files: [], selected: null, content: null });
  t.equal((await select(app, 'missing.md')).statusCode, 400);
});

t.test('lists .md files recursively, newest first, and selects the newest on first read', async t => {
  const app = testApp(t);
  write(app.dataDir, 'old/profile1.md', 'Old', 1000);
  write(app.dataDir, 'resume.md', 'Resume', 2000);
  write(app.dataDir, 'notes.txt', 'Not a Profile', 3000);
  write(app.dataDir, 'draft.md', 'Draft', 3000);
  t.same((await get(app)).json(), {
    files: ['draft.md', 'resume.md', 'old/profile1.md'], selected: 'draft.md', content: 'Draft',
  });
  write(app.dataDir, 'newer.md', 'Newer', 4000);
  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  t.equal((await get(reopened)).json().selected, 'draft.md');
});

t.test('select switches the Profile and survives a restart', async t => {
  const app = testApp(t);
  write(app.dataDir, 'old/profile1.md', 'Old', 1000);
  write(app.dataDir, 'new.md', 'New', 2000);
  const response = await select(app, 'old/profile1.md');
  t.equal(response.statusCode, 200);
  t.same(response.json(), { files: ['new.md', 'old/profile1.md'], selected: 'old/profile1.md', content: 'Old' });
  t.same((await get(app)).json().selected, 'old/profile1.md');
  const reopened = createApp(app.dataDir);
  t.teardown(reopened.close);
  write(app.dataDir, 'old/profile1.md', 'Edited outside the app', 3000);
  t.same((await get(reopened)).json().content, 'Old');
  t.same((await get(reopened)).json().content, 'Old');
  t.same((await select(reopened, 'old/profile1.md')).json().content, 'Edited outside the app');
});

t.test('select rejects paths outside the Profile folder, missing files and non-Markdown files', async t => {
  const app = testApp(t);
  write(app.dataDir, 'a.md', 'A', 1000);
  write(app.dataDir, 'a.txt', 'Text', 1000);
  writeFileSync(join(app.dataDir, 'secret.md'), 'Secret');
  for (const path of ['../secret.md', '/etc/passwd', 'nope.md', 'a.txt', '', 7, undefined]) {
    t.equal((await select(app, path)).statusCode, 400, String(path));
  }
  t.equal((await inject(app.handler, { method: 'PUT', url: '/api/profile/selected', payload: {} })).statusCode, 400);
  t.equal((await get(app)).json().selected, 'a.md');
});

t.test('a deleted selection corrects itself to the newest file', async t => {
  const app = testApp(t);
  write(app.dataDir, 'a.md', 'A', 1000);
  write(app.dataDir, 'b.md', 'B', 2000);
  await select(app, 'a.md');
  rmSync(join(app.dataDir, 'profile', 'a.md'));
  t.same((await get(app)).json(), { files: ['b.md'], selected: 'b.md', content: 'B' });
  rmSync(join(app.dataDir, 'profile', 'b.md'));
  t.same((await get(app)).json(), { files: [], selected: null, content: null });
});

t.test('switching the Profile changes the Judgment input digest', async t => {
  const prompt: PromptDraft = {
    id: 5, title: 'Fit', summary: '', context: '<Job> vs <Profile>', archived: false, enabled: true,
    questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
  };
  const states: string[] = [];
  const app = testApp(t, {
    jev: async input => { states.push(input.state); return { model: 'm', answers: { 1: { type: 'noul', noul: 0.9 } } }; },
    exampleJobs: () => [{ title: 'S', company: 'C', page: 'Page', url: 'https://example.com/s' }],
  });
  write(app.dataDir, 'one.md', 'First', 1000);
  write(app.dataDir, 'two.md', 'Second', 2000);
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/5', payload: prompt });
  const preview = () => inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: 'https://example.com/s', promptId: 5 } });
  await select(app, 'one.md');
  await preview();
  await preview();
  t.same(states, ['Page vs First']);
  write(app.dataDir, 'one.md', 'External edit', 3000);
  t.equal((await get(app)).json().content, 'First');
  await preview();
  t.same(states, ['Page vs First']);
  write(app.dataDir, 'one.md', 'First', 1000);
  await select(app, 'two.md');
  await preview();
  t.same(states, ['Page vs First', 'Page vs Second']);
  await select(app, 'one.md');
  await preview();
  t.equal(states.length, 2);
});
