import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import { createApp } from '../../src/app.ts';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { refreshEvidenceDigests } from '../../src/store/description.ts';
import { setPipeline, testApp } from './helpers.ts';

const prompt: PromptDraft = {
  id: 1, title: 'Remote', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 10, kind: 'noul', instructions: 'Remote?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const answer = { model: 'jev-test', answers: { 10: { type: 'noul', noul: 0.9 } } };
const url = (name: string) => `https://example.com/${name}`;

function setup(t: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1] = {}) {
  const inputs: string[] = [];
  const app = testApp(t, { jev: async (input: JevInput) => { inputs.push(input.state); return answer; }, ...options });
  const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
  t.teardown(() => db.close());
  const intake = async (jobs: object[]) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs } });
    strictEqual(response.statusCode, 200, response.body);
  };
  const page = (name: string, description: string, status = 200) => db.prepare(`INSERT OR REPLACE INTO job_pages
    VALUES (?, 'http', ?, ?, 'text/plain', 'job-pages/x', '2026-01-01', ?, 'selector', NULL)`).run(url(name), status, url(name), description);
  const checks = (name: string, intakeCheck: string | null, pageCheck: string | null) => {
    db.prepare('UPDATE jobs SET intake_check = ?, page_check = ? WHERE url = ?').run(intakeCheck, pageCheck, url(name));
    refreshEvidenceDigests(db, url(name));
  };
  const save = async () => {
    strictEqual((await inject(app.handler, { method: 'PUT', url: '/api/prompts/1', payload: prompt })).statusCode, 200);
    await setPipeline(app, { scoring: [1] });
  };
  const judge = (name: string) => inject(app.handler, { method: 'POST', url: `/api/jobs/${encodeJobId(url(name))}/judge`, payload: {} });
  const detail = async (name: string) => (await inject(app.handler, `/api/jobs/${encodeJobId(url(name))}`)).json();
  return { app, db, inputs, intake, page, checks, save, judge, detail };
}

t.test('<Job> renders the Description from whichever source passed, and Unchecked and Invalid Jobs are not judged', async t => {
  const { app, inputs, intake, page, checks, save, judge, detail } = setup(t);
  await intake([
    { url: url('intake'), description: '  Intake text\n' }, { url: url('page'), description: 'Weak intake' },
    { url: url('unchecked'), description: 'Pending intake' }, { url: url('invalid'), description: 'Bad intake' },
  ]);
  for (const name of ['intake', 'page', 'invalid']) page(name, `${name} page`);
  checks('intake', 'passed', 'passed');
  checks('page', 'failed', 'passed');
  checks('invalid', 'failed', 'failed');
  await save();

  t.equal((await judge('intake')).statusCode, 409);
  t.equal((await judge('page')).statusCode, 409);
  t.same(inputs, [], 'manual refresh does not fall back to single-Prompt JEV when the Pipeline lacks required bindings');
  t.match(await detail('intake'), { job: { description: 'Intake text', state: null } });
  t.match(await detail('unchecked'), { job: { description: null, state: 'Unchecked' } });
  t.match(await detail('invalid'), { job: { description: null, state: 'Invalid' } });
  t.match((await judge('unchecked')).json(), { error: /Pipeline is disabled/ });
  t.match((await judge('invalid')).json(), { error: /Pipeline is disabled/ });

  const estimate = (await inject(app.handler, '/api/runs/estimate?all=true')).json();
  t.match(estimate, { counts: { 'not-run': 3, invalid: 1, all: 4 } });
});

t.test('Example Jobs preview with their text as the Description', async t => {
  const { inputs, save, app } = setup(t, { exampleJobs: () => [{ url: url('example'), title: 'Example', company: 'Co', page: '\nExample text  ' }] });
  await save();
  const response = await inject(app.handler, { method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url('example'), promptId: 1 } });
  t.match(response.json(), { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });
  t.same(inputs, ['Example text']);
});

t.test('the migration keeps existing Descriptions and Judgments current', async t => {
  const { app, db, inputs, intake, page, save, judge } = setup(t);
  await intake([{ url: url('kept'), description: 'Intake never checked' }, { url: url('never') }]);
  page('kept', 'Kept page');
  db.prepare("UPDATE jobs SET page_check = 'passed' WHERE url = ?").run(url('kept'));
  refreshEvidenceDigests(db, url('kept'));
  await save();
  t.equal((await judge('kept')).statusCode, 409);
  await app.close();

  db.exec(`ALTER TABLE jobs DROP COLUMN intake_check;
    ALTER TABLE jobs DROP COLUMN page_check;
    ALTER TABLE jobs ADD COLUMN fetch_required INTEGER NOT NULL DEFAULT 1; ALTER TABLE jobs ADD COLUMN judgment_required INTEGER NOT NULL DEFAULT 1;
    DELETE FROM migrations WHERE name = '015_description_checks.ts'`);
  const migrated = createApp(app.dataDir, {
    jev: async () => { throw new Error('Unexpected JEV call'); },
    fetchPage: async () => { throw new Error('Unexpected Job Page fetch'); },
  });
  t.teardown(() => migrated.close());
  const get = async (name: string) => (await inject(migrated.handler, `/api/jobs/${encodeJobId(url(name))}`)).json();
  t.match(await get('kept'), { job: { description: 'Kept page', state: null }, judgments: [{ prompt: { id: 1 }, state: 'Not judged' }] });
  t.match(await get('never'), { job: { state: 'Unchecked' } });
  t.same(db.prepare('SELECT count(*) AS n FROM judgments').get(), { n: 0 });
  t.same(inputs, [], 'migration does not start historical scoring');
});
