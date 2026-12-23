import { createHash } from 'node:crypto';
import { strictEqual } from 'node:assert';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inject } from 'light-my-request';
import t from 'tap';
import type { JevInput } from '../../src/judgment/jev.ts';
import type { PromptDraft } from '../../src/judgment/prompt.ts';
import { setPipeline, testApp } from './helpers.ts';

const check: PromptDraft = {
  id: 1, title: 'Usable posting', summary: '', context: '<Job>', archived: false, enabled: false,
  questions: [{ id: 10, kind: 'noul', instructions: 'Is this a usable job posting?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const description: PromptDraft = {
  id: 2, title: 'Description', summary: '', context: '<Job>', archived: false, enabled: true,
  questions: [{ id: 20, kind: 'noul', instructions: 'Good fit?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const metadata: PromptDraft = {
  id: 3, title: 'Metadata', summary: '', context: '<JobMetadata>\n\n<Job>', archived: false, enabled: true,
  questions: [{ id: 30, kind: 'noul', instructions: 'Good pay?', yes: 'Yes', no: 'No', threshold: 0.5, dealBreaker: false, criteria: [] }],
};
const final: PromptDraft = {
  id: 91, title: 'Final', summary: '', context: '<Outlet>', archived: false, enabled: false,
  questions: [{ id: 911, kind: 'score', instructions: 'Overall?', yes: '', no: '', threshold: 0.5, dealBreaker: false,
    criteria: [{ id: 1, name: 'Low', description: '' }, { id: 2, name: 'High', description: '' }] }],
};
const url = (name: string) => `https://example.com/evidence-${name}`;
const pageText = 'Write reliable software and work with teammates to improve it. '.repeat(5).trim();
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function setup(t: Parameters<typeof testApp>[0], options: { pageBody?: () => string } = {}) {
  const states: Record<number, string[]> = { 1: [], 2: [], 3: [] };
  const app = testApp(t, {
    jev: async (input: JevInput) => {
      const [questionId, question] = Object.entries(input.questions)[0]!;
      states[Math.floor(Number(questionId) / 10)]?.push(input.state);
      if (question.type === 'score') {
        return { model: 'jev-test', answers: { [questionId]: { type: 'score', score: 1, legend: { 0: 'Low', 1: 'High' }, probabilities: { 0: 0.1, 1: 0.9 }, confidence: 0.9 } } };
      }
      return { model: 'jev-test', answers: { [questionId]: { type: 'noul', noul: /weak/i.test(input.state) ? 0.1 : 0.9 } } };
    },
    fetchPage: async () => ({
      kind: 'page' as const, via: 'http', status: 200, finalUrl: url('posting'), contentType: 'text/html',
      body: Buffer.from(options.pageBody?.() ?? `<html><body><main>${pageText}</main></body></html>`),
    }),
  });
  const ready = async () => {
    for (const prompt of [check, description, metadata, final]) {
      const response = await inject(app.handler, { method: 'PUT', url: `/api/prompts/${prompt.id}`, payload: prompt });
      strictEqual(response.statusCode, 200, response.body);
    }
    await setPipeline(app, { descriptionCheck: 1, scoring: [2, 3], finalScore: 91 });
  };
  const intake = async (job: object) => {
    const response = await inject(app.handler, { method: 'POST', url: '/api/intake', payload: { source: 'synthetic', jobs: [job] } });
    strictEqual(response.statusCode, 200, response.body);
    await app.pipeline.idle();
    return response.json().results[0].status as string;
  };
  const evidence = (jobUrl: string) => {
    const db = new DatabaseSync(join(app.dataDir, 'jobs.sqlite'));
    try {
      return db.prepare('SELECT description_digest AS description, job_metadata_digest AS metadata, intake_revision AS revision FROM jobs WHERE url = ?')
        .get(jobUrl) as { description: string | null; metadata: string; revision: number };
    } finally { db.close(); }
  };
  return { app, states, ready, intake, evidence };
}

t.test('Intake stores the rendered Job Metadata identity, and the Description identity once the Intake description passes', async t => {
  const { ready, intake, evidence, states } = setup(t);
  await ready();
  await intake({ url: url('intake'), title: 'Engineer', company: 'Acme', description: 'Strong posting', remote: true });
  t.same(evidence(url('intake')), {
    description: sha('Strong posting'),
    metadata: sha('Job title: Engineer\nCompany: Acme\nWork arrangement: Remote'),
    revision: 1,
  });
  t.same(states[2], ['Strong posting']);
  t.same(states[3], ['Job title: Engineer\nCompany: Acme\nWork arrangement: Remote\n\nStrong posting']);
});

t.test('a metadata-only resubmission changes only the Job Metadata identity', async t => {
  const { ready, intake, evidence } = setup(t);
  await ready();
  await intake({ url: url('metadata'), title: 'Engineer', description: 'Strong posting' });
  const before = evidence(url('metadata'));
  t.equal(await intake({ url: url('metadata'), title: 'Senior Engineer', description: '  Strong posting\n' }), 'updated');
  t.same(evidence(url('metadata')), { description: before.description, metadata: sha('Job title: Senior Engineer'), revision: before.revision });
});

t.test('the Description identity follows the per-source checks as resubmissions switch between Intake and the Job Page', async t => {
  const { ready, intake, evidence, states } = setup(t);
  await ready();
  await intake({ url: url('switch') });
  t.same(evidence(url('switch')), { description: sha(pageText), metadata: sha('missing'), revision: 1 });
  t.same(states[2], [pageText], 'the identity is the Description that scoring Prompts read');

  await intake({ url: url('switch'), description: 'Strong new posting' });
  t.same(evidence(url('switch')), { description: sha('Strong new posting'), metadata: sha('missing'), revision: 2 });

  await intake({ url: url('switch'), description: 'Weak posting' });
  t.same(evidence(url('switch')), { description: sha(pageText), metadata: sha('missing'), revision: 3 });
});

t.test('a Job without a usable Description has no Description identity', async t => {
  const { ready, intake, evidence } = setup(t, { pageBody: () => `<html><body><main>${'Weak posting text. '.repeat(10)}</main></body></html>` });
  await ready();
  await intake({ url: url('invalid'), title: 'Engineer', description: 'Weak posting' });
  t.same(evidence(url('invalid')), { description: null, metadata: sha('Job title: Engineer'), revision: 1 });
});
