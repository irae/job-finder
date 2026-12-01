import { inject } from 'light-my-request';
import t from 'tap';
import type { JevInput } from '../../src/judgment/jev.ts';
import { seedJobPage, setJobFlags, setPipeline, testApp } from './helpers.ts';

const url = (label: string) => `https://example.com/${label}`;
const noul = (id: number, threshold = 0.5) => ({ id, kind: 'noul', instructions: 'Fit?', yes: 'Yes', no: 'No', threshold, dealBreaker: false, criteria: [] });
const upstream = (id: number) => ({ id, title: `Up ${id}`, summary: '', context: '<Job>', archived: false, enabled: true, questions: [noul(id * 10)] });
const final = { id: 9, title: 'Final', summary: '', context: 'Upstream:\n<Outlet>', archived: false, enabled: false,
  questions: [{ id: 90, kind: 'score', instructions: 'Overall?', yes: '', no: '', dealBreaker: false, threshold: 0.7,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }] };

async function setup(t: Parameters<typeof testApp>[0], jev: (input: JevInput) => Promise<unknown> = async () => undefined) {
  const calls: JevInput[] = [];
  let gate: Promise<void> | null = null;
  const app = testApp(t, { jev: async input => {
    calls.push(input);
    if (gate) await gate;
    return (await jev(input)) ?? (Object.keys(input.questions).includes('90')
      ? { model: 'jev-test', answers: { 90: { type: 'score', score: 1, confidence: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0, 1: 1 } } } }
      : { model: 'jev-test', answers: Object.fromEntries(Object.keys(input.questions).map(id => [id, { type: 'noul', noul: 0.9 }])) });
  } });
  const request = (options: Parameters<typeof inject>[1]) => inject(app.handler, options);
  const scoring = new Set<number>();
  const save = async (prompt: { id: number; enabled?: boolean } & Record<string, unknown>) => {
    const res = await request({ method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
    if (res.statusCode === 200) {
      if (prompt.enabled) scoring.add(prompt.id);
      else scoring.delete(prompt.id);
      await setPipeline(app, { scoring: [...scoring] });
    }
    return res;
  };
  const estimate = (promptId: number, selection: string) => request(`/api/runs/estimate?promptId=${promptId}&selection=${selection}`);
  const start = (promptId: number, selection: string) => request({ method: 'POST', url: '/api/runs/start', payload: { promptId, selection } });
  const preview = (label: string, promptId: number) => request({ method: 'POST', url: '/api/judgment/preview', payload: { jobUrl: url(label), promptId } });
  const addJobs = async (labels: string[]) => {
    await request({ method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: labels.map(label => ({ url: url(label) })) } });
    for (const label of labels) {
      seedJobPage(app, url(label), label);
      await setJobFlags(app, url(label), { starred: true });
    }
  };
  const runs = async () => (await request('/api/runs')).json().runs;
  const settle = async () => {
    for (let i = 0; i < 200 && (await runs()).some((run: { status: string }) => run.status === 'running'); i++) await new Promise(r => setTimeout(r, 5));
  };
  return { app, calls, request, save, estimate, start, preview, addJobs, runs, settle,
    hold: () => { let open!: () => void; gate = new Promise(r => { open = r; }); return () => { gate = null; open(); }; } };
}

t.test('Runs reject Prompts with neither Job nor Outlet, and Outlet Prompts without In use Prompts', async t => {
  const { save, estimate, start, addJobs } = await setup(t);
  await addJobs(['a']);
  await save({ ...upstream(1), context: 'No pills', enabled: false });
  await save(final);
  for (const [id, issue] of [[1, /Job or Outlet pill/], [9, /ordinary Prompt in Pipeline/]] as const) {
    const estimated = await estimate(id, 'all');
    t.equal(estimated.statusCode, 200);
    t.match(estimated.json(), { matchingJobs: 0, issues: [issue] });
    const started = await start(id, 'all');
    t.equal(started.statusCode, 400);
    t.match(started.json(), { error: issue });
  }
});

t.test('Outlet Runs skip Jobs with Not judged In use Prompts and send the Outlet Markdown', async t => {
  const { save, estimate, start, preview, addJobs, calls, settle } = await setup(t);
  await addJobs(['both', 'stale', 'half', 'none']);
  await save(upstream(1));
  await save(upstream(2));
  await save(final);
  for (const label of ['both', 'stale', 'half']) await preview(label, 1);
  for (const label of ['both', 'stale']) await preview(label, 2);
  await save({ ...upstream(2), questions: [noul(20, 0.7)] });
  await preview('both', 2);

  for (const selection of ['not-judged', 'stale', 'all']) {
    t.match((await estimate(9, selection)).json(), { skippedMissingInUse: 2, issues: [] }, selection);
  }
  t.match((await estimate(9, 'all')).json(), { matchingJobs: 2 });
  t.match((await estimate(1, 'all')).json(), { skippedMissingInUse: 0, matchingJobs: 4 });
  calls.length = 0;
  t.equal((await start(9, 'not-judged')).statusCode, 202);
  await settle();
  t.equal(calls.length, 2);
  const states = calls.map(call => call.state).sort();
  t.ok(states.every(state => state.startsWith('Upstream:\n') && state.includes('Result: yes')));
  t.notOk(states.some(state => state.includes('Up 1') || state.includes('Up 2')));
  t.notOk(states.some(state => state.includes('<Outlet>')));
  t.match((await estimate(9, 'not-judged')).json(), { matchingJobs: 0, skippedMissingInUse: 2 });
});

t.test('Outlet Runs reflect upstream Threshold edits on Jobs still in the queue', async t => {
  const { save, start, preview, addJobs, calls, settle, hold } = await setup(t);
  await addJobs(['a', 'b']);
  await save(upstream(1));
  await save(final);
  for (const label of ['a', 'b']) await preview(label, 1);
  calls.length = 0;
  const release = hold();
  try {
    t.equal((await start(9, 'all')).statusCode, 202);
    for (let i = 0; i < 100 && !calls.length; i++) await new Promise(r => setTimeout(r, 5));
    t.equal(calls.length, 1, 'the first Job is in flight before the edit');
    t.equal((await save({ ...upstream(1), questions: [noul(10, 0.95)] })).statusCode, 200);
  } finally { release(); }
  await settle();
  t.equal(calls.length, 2);
  t.match(calls[0]?.state, /Result: yes/);
  t.match(calls[1]?.state, /Result: no/);
});

for (const change of ['none in use', 'new Not judged Prompt']) {
  t.test(`Outlet Runs skip queued Jobs when upstream changes to ${change}`, async t => {
    const { save, start, preview, addJobs, calls, settle, hold, runs } = await setup(t);
    await addJobs(['a', 'b']);
    await save(upstream(1));
    await save(final);
    for (const label of ['a', 'b']) await preview(label, 1);
    calls.length = 0;
    const release = hold();
    let runId: number;
    try {
      const started = await start(9, 'all');
      t.equal(started.statusCode, 202);
      runId = started.json().run.id;
      for (let i = 0; i < 100 && !calls.length; i++) await new Promise(r => setTimeout(r, 5));
      t.equal(calls.length, 1);
      t.equal((await save(change === 'none in use' ? { ...upstream(1), enabled: false } : upstream(2))).statusCode, 200);
    } finally { release(); }
    await settle();
    t.equal(calls.length, 1, 'no call with an incomplete Outlet');
    t.match((await runs()).find((run: { id: number }) => run.id === runId), { status: 'completed', jobs: 1, answered: 1, failed: 0 });
  });
}

t.test('Stale Outlet selection follows upstream re-runs and Threshold edits, and Stop/Resume works by Unique Prompt', async t => {
  let upNoul = 0.9;
  const { app, save, estimate, start, preview, addJobs, calls, settle, hold, request, runs } = await setup(t, async input =>
    Object.keys(input.questions).includes('10') ? { model: 'jev-test', answers: { 10: { type: 'noul', noul: upNoul } } } : undefined);
  await addJobs(['a', 'b', 'c']);
  await save(upstream(1));
  await save(final);
  for (const label of ['a', 'b', 'c']) await preview(label, 1);
  await start(9, 'all');
  await settle();
  t.match((await estimate(9, 'stale')).json(), { matchingJobs: 0 });

  await save({ ...upstream(1), questions: [noul(10, 0.95)] });
  t.match((await estimate(9, 'stale')).json(), { matchingJobs: 3 }, 'Threshold edit changes the Outlet');
  await save(upstream(1));
  t.match((await estimate(9, 'stale')).json(), { matchingJobs: 0 });

  upNoul = 0.2;
  for (const label of ['a', 'b']) {
    seedJobPage(app, url(label), `${label} v2`);
    await preview(label, 1);
  }
  t.match((await estimate(9, 'stale')).json(), { matchingJobs: 2, skippedMissingInUse: 0 }, 'upstream re-run changes the Outlet');

  const release = hold();
  calls.length = 0;
  const started = (await start(9, 'stale')).json();
  for (let i = 0; i < 100 && !calls.length; i++) await new Promise(r => setTimeout(r, 5));
  t.equal((await request({ method: 'POST', url: '/api/runs/stop', payload: { runId: started.run.id, sessionsCount: 1 } })).statusCode, 202);
  release();
  await settle();
  t.match((await estimate(9, 'stale')).json(), { matchingJobs: 1, resumableRun: { id: started.run.id, processed: 1 } });
  t.match((await start(9, 'stale')).json(), { resumed: true, run: { id: started.run.id, processed: 1, total: 2 } });
  await settle();
  t.match((await runs())[0], { id: started.run.id, status: 'completed', answered: 2 });
  t.match((await estimate(9, 'stale')).json(), { matchingJobs: 0, resumableRun: null });
});
