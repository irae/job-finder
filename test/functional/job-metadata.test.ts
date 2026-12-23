import { inject } from 'light-my-request';
import t from 'tap';
import { encodeJobId } from '../../src/jobs/job-id.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { inboxAgreement, seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = (label: string) => `https://example.com/metadata-${label}`;
const question = { id: 71, kind: 'noul' as const, instructions: 'Is the pay acceptable?', yes: 'Yes', no: 'No', threshold: 0.5,
  dealBreaker: false, criteria: [] };
const withMetadata: PromptDraft = { id: 1, title: 'Pay', summary: '', context: '<Job>\n\n<JobMetadata>', archived: false, enabled: true,
  questions: [question] };
const jobOnly: PromptDraft = { ...withMetadata, id: 2, title: 'Fit', context: 'Job:\n<Job>' };
const submission = {
  url: url('a'), title: 'Product Engineer', company: 'Example Co.', description: 'Intake text is never read', remote: true,
  skills: ['Vue', 'TypeScript'], salary: { min: 120000, max: 150000, currency: 'USD', period: 'year' },
};
const metadata = ['Job title: Product Engineer', 'Company: Example Co.', 'Work arrangement: Remote',
  'Skills: TypeScript; Vue', 'Salary: USD 120,000~150,000 per year'].join('\n');

function setup(t: Parameters<typeof testApp>[0], options: Parameters<typeof testApp>[1] = {}) {
  const states: string[] = [];
  const app = testApp(t, { jev: async ({ state }) => {
    states.push(state);
    return { model: 'fake-jev', answers: { 71: { type: 'noul', noul: 0.8 } } };
  }, ...options });
  const post = (path: string, payload: object) => inject(app.handler, { method: 'POST', url: path, payload });
  const intake = (...jobs: object[]) => post('/api/intake', { source: 'synthetic', jobs });
  const scoring = new Set<number>();
  const save = async (prompt: PromptDraft) => {
    const res = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
    if (res.statusCode === 200 && prompt.enabled) {
      scoring.add(prompt.id);
      await setPipeline(app, { scoring: [...scoring] });
    }
    return res;
  };
  const preview = async (jobUrl: string, promptId: number | 'all' = 'all', lookup = false) =>
    (await post(`/api/judgment/preview${lookup ? '/answer' : ''}`, { jobUrl, promptId })).json().results;
  const judgmentStates = async (jobUrl: string) => {
    await inboxAgreement(app);
    return (await inject(app.handler, `/api/jobs/${encodeJobId(jobUrl)}?view=inbox`)).json()
      .judgments.map((judgment: { state: string }) => judgment.state);
  };
  return { app, states, intake, save, preview, post, judgmentStates };
}

t.test('Preview sends the Job Metadata rendered from the latest Intake submission, and missing for Example Jobs', async t => {
  const { app, states, intake, save, preview } = setup(t, {
    exampleJobs: () => [{ url: 'https://example.com/example-job', title: 'Example', company: 'Example Co', page: 'Example page',
      locations: ['Canada'], remote: true }],
  });
  t.equal((await save(withMetadata)).statusCode, 200);
  t.match(await preview('https://example.com/example-job', 1), [{ outcome: { status: 'Answered', state: 'Example page\n\nmissing' } }]);

  await intake({ ...submission, title: 'Old title' });
  await intake(submission);
  seedJobPage(app, url('a'), 'Job Page text');
  await setJobFlags(app, url('a'), { starred: true });
  t.match(await preview(url('a'), 1), [{ outcome: { status: 'Answered', state: `Job Page text\n\n${metadata}` } }]);
  t.same(states, ['Example page\n\nmissing', `Job Page text\n\n${metadata}`]);
});

t.test('a metadata change makes only metadata-using Judgments Stale, and restored metadata reuses only before replacement', async t => {
  const { app, states, intake, save, post, judgmentStates } = setup(t);
  await intake(submission);
  seedJobPage(app, url('a'), 'Job Page text');
  await setJobFlags(app, url('a'), { starred: true });
  await save(withMetadata);
  await save(jobOnly);
  const batch = async () => (await post('/api/judgment/starred-batch', { promptId: 'all' })).json();
  t.match(await batch(), { answered: 2, reused: 0 });
  t.same(await judgmentStates(url('a')), ['Answered', 'Answered']);

  await intake({ ...submission, skills: ['TypeScript', 'Vue', ' Vue '], notes: 'Not part of Job Metadata' });
  t.same(await judgmentStates(url('a')), ['Answered', 'Answered']);

  await intake({ ...submission, salary: { ...submission.salary, estimated: true } });
  t.same(await judgmentStates(url('a')), ['Stale', 'Answered']);
  await intake(submission);
  t.same(await judgmentStates(url('a')), ['Answered', 'Answered']);
  t.match(await batch(), { answered: 0, reused: 2 });
  t.equal(states.length, 2);

  await intake({ ...submission, salary: { ...submission.salary, estimated: true } });
  t.same(await judgmentStates(url('a')), ['Stale', 'Answered']);
  const judged = await post('/api/judgment/preview', { jobUrl: url('a'), promptId: 1, group: 'starred' });
  t.match(judged.json(), { results: [{ promptId: 1, outcome: { status: 'Answered' } }] });
  t.match(states.at(-1), /Salary: USD 120,000~150,000 per year \(estimated\)$/);

  await intake(submission);
  t.same(await judgmentStates(url('a')), ['Stale', 'Answered']);
  t.match(await batch(), { answered: 1, reused: 1 });
  t.equal(states.length, 4);
});

t.test('Unchecked and Invalid Jobs stay so for metadata-using Prompts and make no call', async t => {
  const { app, states, intake, save, post, preview, judgmentStates } = setup(t);
  await intake({ ...submission, url: url('unfetched') }, { ...submission, url: url('invalid') });
  seedJobPage(app, url('invalid'), ' ');
  await save(withMetadata);
  await setJobFlags(app, url('unfetched'), { starred: true });
  t.same(await judgmentStates(url('unfetched')), ['Unchecked']);
  t.same(await judgmentStates(url('invalid')), ['Invalid']);
  t.match(await preview(url('unfetched'), 1), [{ outcome: { status: 'Unchecked' } }]);
  t.match((await post('/api/judgment/starred-batch', { promptId: 1 })).json(), { unchecked: 1, answered: 0 });
  t.equal(states.length, 0);
});
