import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inject } from 'light-my-request';
import t from 'tap';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { testApp } from './helpers.ts';

type App = { handler: Parameters<typeof inject>[0] };
const preferences = (app: App) => inject(app.handler, '/api/candidate/preferences');
const refresh = (app: App) => inject(app.handler, { method: 'POST', url: '/api/candidate/refresh', payload: {} });

t.test('Candidate Preferences reads preferences.md from the data directory', async t => {
  const app = testApp(t);
  const path = join(app.dataDir, 'preferences.md');
  writeFileSync(path, '# Pay\n\nUSD 150k or more');
  const response = await preferences(app);
  t.equal(response.statusCode, 200);
  t.same(response.json(), { files: [], selected: null, path, content: '# Pay\n\nUSD 150k or more' });
});

t.test('absent Candidate Preferences report the expected path with no content', async t => {
  const app = testApp(t);
  t.same((await preferences(app)).json(), { files: [], selected: null, path: join(app.dataDir, 'preferences.md'), content: null });
});

t.test('blank Candidate Preferences are returned as written', async t => {
  const app = testApp(t);
  writeFileSync(join(app.dataDir, 'preferences.md'), ' \n');
  t.equal((await preferences(app)).json().content, ' \n');
});

t.test('a replaced, removed or restored preferences file is shown only after Refresh', async t => {
  const app = testApp(t);
  const path = join(app.dataDir, 'preferences.md');
  t.equal((await preferences(app)).json().content, null);
  writeFileSync(path, 'First');
  t.equal((await preferences(app)).json().content, null);
  t.same((await refresh(app)).json().preferences, { files: [], selected: null, path, content: 'First' });
  writeFileSync(path, 'Second');
  t.equal((await preferences(app)).json().content, 'First');
  t.equal((await refresh(app)).json().preferences.content, 'Second');
  t.equal((await preferences(app)).json().content, 'Second');
  rmSync(path);
  t.equal((await preferences(app)).json().content, 'Second');
  t.equal((await refresh(app)).json().preferences.content, null);
  writeFileSync(path, 'First');
  t.equal((await refresh(app)).json().preferences.content, 'First');
});

t.test('a Candidate document read failure does not return an absolute path', async t => {
  const app = testApp(t);
  const path = join(app.dataDir, 'preferences.md');
  writeFileSync(path, 'hidden');
  chmodSync(path, 0o000);
  const response = await preferences(app);
  t.equal(response.statusCode, 500);
  t.notOk(response.body.includes(app.dataDir), response.body);
});

t.test('Refresh reports both Candidate documents and needs a JSON request', async t => {
  const app = testApp(t);
  mkdirSync(join(app.dataDir, 'profile'));
  writeFileSync(join(app.dataDir, 'profile', 'resume.md'), 'Resume');
  writeFileSync(join(app.dataDir, 'preferences.md'), 'Prefs');
  t.same((await refresh(app)).json(), {
    profile: { files: ['resume.md'], selected: 'resume.md', content: 'Resume' },
    preferences: { files: ['resume.md'], selected: null, path: join(app.dataDir, 'preferences.md'), content: 'Prefs' },
  });
  t.equal((await inject(app.handler, { method: 'POST', url: '/api/candidate/refresh' })).statusCode, 415);
});

t.test('Judgments use the cached Profile until Refresh', async t => {
  const prompt: PromptDraft = {
    id: 1, title: 'Fit', summary: '', context: '<Job> vs <Profile>', archived: false, enabled: true,
    questions: [{ id: 1, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
  };
  const states: string[] = [];
  const app = testApp(t, {
    jev: async input => { states.push(input.state); return { model: 'm', answers: { 1: { type: 'noul', noul: 0.9 } } }; },
    exampleJobs: () => [{ title: 'S', company: 'C', page: 'Page', url: 'https://example.com/s' }],
  });
  const file = join(app.dataDir, 'profile', 'resume.md');
  mkdirSync(join(app.dataDir, 'profile'));
  writeFileSync(file, 'First');
  await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt });
  const preview = () => inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: 'https://example.com/s', promptId: 1 } });
  await preview();
  writeFileSync(file, 'Second');
  await preview();
  t.same(states, ['Page vs First']);
  await refresh(app);
  await preview();
  t.same(states, ['Page vs First', 'Page vs Second']);
});
