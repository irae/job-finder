import type { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';
import { prepareDescriptionCheckInput } from '../judgment/description-check.ts';
import { inputDigest, prepareInput, type CandidateDocuments } from '../judgment/inputs.ts';
import type { SavedAnswer } from '../judgment/evaluate.ts';
import { renderOutlet } from '../judgment/outlet.ts';
import type { Prompt } from '../judgment/prompt.ts';
import { resolveAnswer } from '../judgment/prompt.ts';
import type { PipelineConfigSnapshot } from '../pipeline/engine.ts';
import { intakeDescription, jobEvidence } from '../store/description.ts';
import type { JudgmentStore, PromptJudgment } from '../store/judgments.ts';
import { pipelineDigest } from './digest.ts';

export const selectionBuckets = ['not-run', 'incomplete', 'stale', 'stopped', 'invalid'] as const;
export type SelectionBucket = typeof selectionBuckets[number];
export type SelectionCounts = Record<SelectionBucket | 'all', number>;

const emptyCounts = (): SelectionCounts => ({ 'not-run': 0, incomplete: 0, stale: 0, stopped: 0, invalid: 0, all: 0 });

export function canonicalSelection(input: { all?: boolean; selections?: readonly string[] }): string | null {
  if (input.all) return 'all';
  if (!input.selections?.length) return null;
  const known = new Set<string>(selectionBuckets);
  if (input.selections.some(item => !known.has(item))) return null;
  const chosen = new Set(input.selections);
  const canonical = selectionBuckets.filter(bucket => chosen.has(bucket)).join(',');
  return canonical || null;
}

export type SelectedJob = { url: string; title: string | null; company: string | null };
export type RunProjection = {
  canonical: string;
  digest: string;
  pipelineEnabled: boolean;
  counts: SelectionCounts;
  jobs: SelectedJob[];
  estimatedCalls: number;
  estimatedInputTokens: number;
  estimatedCostUsd: number;
  snapshot: PipelineConfigSnapshot;
};

type Attempt = { stopped: boolean; requiredSteps: string[]; outcomes: Record<string, { status?: string }> };
type Version = { digest: string; answer: SavedAnswer; definition: Prompt };
type JobRow = {
  url: string; title: string | null; company: string | null; data: string;
  intakeCheck: 'passed' | 'failed' | null; pageCheck: 'passed' | 'failed' | null; pageDescription: string | null;
  stopped: number | null; requiredSteps: string | null; outcomes: string | null;
};

const TOKEN_RATE = 0.042 / 1_000_000;
const DEFAULT_INPUT_TOKENS = 3000;

function chosenBuckets(canonical: string) {
  return canonical === 'all' ? null : new Set(canonical.split(','));
}

function projectPrompt(url: string, prompt: Prompt, evidence: ReturnType<typeof jobEvidence>, candidate: CandidateDocuments,
  versions: Map<string, Map<number, Map<string, Version>>>, newest: Map<string, Map<number, Version>>,
): PromptJudgment {
  const input = evidence.description.state ? null : prepareInput(prompt, evidence, candidate);
  const digest = input && !('status' in input) ? inputDigest(prompt, input) : null;
  const available = versions.get(url)?.get(prompt.id);
  if (evidence.description.state || !available?.size || !digest) {
    return { prompt, state: evidence.description.state ?? 'Not judged', answer: null, evaluatedAt: null };
  }
  const current = available.get(digest);
  const row = current ?? newest.get(url)?.get(prompt.id);
  if (!row) return { prompt, state: 'Not judged', answer: null, evaluatedAt: null };
  const judgment: PromptJudgment = { prompt, state: current ? 'Answered' : 'Stale', answer: row.answer, evaluatedAt: null };
  if (!current) {
    const staleRatings = Object.fromEntries(row.definition.questions.flatMap(question => {
      const raw = row.answer.answers[question.id];
      if (raw?.type !== 'score' || question.kind !== 'score') return [];
      const result = resolveAnswer(raw, question);
      return result.kind === 'score' ? [[question.id, result.normalized]] : [];
    }));
    if (Object.keys(staleRatings).length) judgment.staleRatings = staleRatings;
  }
  return judgment;
}

export async function projectSelection(db: DatabaseSync, judgments: JudgmentStore, canonical: string, chunkSize = 200): Promise<RunProjection> {
  const pipeline = judgments.pipelineConfig();
  const prompts = judgments.prompts();
  const byId = new Map(prompts.map(prompt => [prompt.id, prompt]));
  const boundIds = [pipeline.descriptionCheckPromptId, ...pipeline.inUsePromptIds, pipeline.finalScorePromptId]
    .filter((id): id is number => id !== null);
  const candidate = await judgments.candidate();
  const descriptionPrompt = pipeline.descriptionCheckPromptId === null ? null : byId.get(pipeline.descriptionCheckPromptId) ?? null;
  const scoring = pipeline.inUsePromptIds.flatMap(id => {
    const prompt = byId.get(id);
    return prompt ? [prompt] : [];
  });
  const finalPrompt = pipeline.finalScorePromptId === null ? null : byId.get(pipeline.finalScorePromptId) ?? null;
  const snapshot: PipelineConfigSnapshot = {
    pipeline, prompts: boundIds.flatMap(id => {
      const prompt = byId.get(id);
      return prompt ? [prompt] : [];
    }), candidate,
  };
  const versions = new Map<string, Map<number, Map<string, Version>>>();
  const newest = new Map<string, Map<number, Version>>();
  if (boundIds.length) {
    const rows = db.prepare(`SELECT url, prompt_id, input_digest, outcome, definition FROM judgments
      WHERE prompt_id IN (SELECT value FROM json_each(?)) AND json_extract(outcome, '$.status') = 'Answered'
      ORDER BY id DESC`).all(JSON.stringify(boundIds)) as { url: string; prompt_id: number; input_digest: string; outcome: string; definition: string }[];
    for (const row of rows) {
      let byPrompt = versions.get(row.url);
      if (!byPrompt) versions.set(row.url, byPrompt = new Map());
      let byDigest = byPrompt.get(row.prompt_id);
      if (!byDigest) byPrompt.set(row.prompt_id, byDigest = new Map());
      if (!byDigest.has(row.input_digest)) {
        const version = { digest: row.input_digest, answer: JSON.parse(row.outcome) as SavedAnswer, definition: JSON.parse(row.definition) as Prompt };
        byDigest.set(row.input_digest, version);
        let first = newest.get(row.url);
        if (!first) newest.set(row.url, first = new Map());
        if (!first.has(row.prompt_id)) first.set(row.prompt_id, version);
      }
    }
  }
  const averages = new Map<number, number>();
  if (boundIds.length) {
    const rows = db.prepare(`SELECT prompt_id, AVG(input_tokens) AS avg FROM judgments
      WHERE prompt_id IN (SELECT value FROM json_each(?)) AND json_extract(outcome, '$.status') = 'Answered' AND input_tokens IS NOT NULL
      GROUP BY prompt_id`).all(JSON.stringify(boundIds)) as { prompt_id: number; avg: number | null }[];
    for (const row of rows) if (row.avg !== null) averages.set(row.prompt_id, row.avg);
  }
  const jobs = db.prepare(`SELECT jobs.url, jobs.title, jobs.company, jobs.data,
      jobs.intake_check AS intakeCheck, jobs.page_check AS pageCheck, job_pages.description AS pageDescription,
      attempts.stopped AS stopped, attempts.required_steps AS requiredSteps, attempts.outcomes AS outcomes
    FROM jobs
    LEFT JOIN job_pages ON job_pages.url = jobs.url
    LEFT JOIN pipeline_attempts attempts ON attempts.url = jobs.url
    WHERE jobs.archived = 0 AND jobs.applied IS NULL
    ORDER BY jobs.first_seen DESC, jobs.url`).all() as JobRow[];
  const counts = emptyCounts();
  const selected: SelectedJob[] = [];
  const include = chosenBuckets(canonical);
  let calls = 0;
  let tokens = 0;
  let seen = 0;
  for (const row of jobs) {
    if (++seen % chunkSize === 0) await setImmediate();
    const evidence = jobEvidence({ data: row.data, intakeCheck: row.intakeCheck, pageCheck: row.pageCheck, pageDescription: row.pageDescription });
    const attempt: Attempt | null = row.outcomes === null ? null : {
      stopped: row.stopped === 1,
      requiredSteps: JSON.parse(row.requiredSteps ?? '[]') as string[],
      outcomes: JSON.parse(row.outcomes) as Attempt['outcomes'],
    };
    const invalid = evidence.description.state === 'Invalid';
    const stopped = attempt?.stopped ?? false;
    const untouched = !attempt || Object.values(attempt.outcomes).every(outcome => outcome.status === 'queued');
    const described = evidence.description.state === null;
    const judgments = described ? scoring.map(prompt => projectPrompt(row.url, prompt, evidence, candidate, versions, newest)) : [];
    const missingScore = described && judgments.some(item => item.answer === null);
    const outlet = described && finalPrompt ? renderOutlet(judgments) : '';
    const finalJudgment = described && finalPrompt
      ? projectPrompt(row.url, finalPrompt, { ...evidence, outlet }, candidate, versions, newest) : null;
    const missingFinal = described && !!finalPrompt && finalJudgment?.answer === null;
    const requiredError = !!attempt && attempt.requiredSteps.some(id => attempt.outcomes[id]?.status === 'error');
    const failedUnchecked = evidence.description.state === 'Unchecked' && !!attempt && !untouched;
    const buckets: SelectionBucket[] = [];
    if (!invalid && !stopped && untouched) buckets.push('not-run');
    if (!invalid && !stopped && (missingScore || missingFinal || requiredError || failedUnchecked)) buckets.push('incomplete');
    if (!invalid && !stopped && (judgments.some(item => item.state === 'Stale') || finalJudgment?.state === 'Stale')) buckets.push('stale');
    if (stopped) buckets.push('stopped');
    if (invalid) buckets.push('invalid');
    for (const bucket of buckets) counts[bucket]++;
    counts.all++;
    if (include && !buckets.some(bucket => include.has(bucket))) continue;
    selected.push({ url: row.url, title: row.title, company: row.company });
    const add = (prompt: Prompt | null, missing: boolean) => {
      if (!prompt || !missing) return;
      calls++;
      tokens += averages.get(prompt.id) ?? DEFAULT_INPUT_TOKENS;
    };
    add(descriptionPrompt, descriptionMissing(row.url, descriptionPrompt, evidence, versions));
    let scoringCall = false;
    for (const prompt of scoring) {
      const missing = !described || judgments.find(item => item.prompt.id === prompt.id)?.state !== 'Answered';
      if (missing) scoringCall = true;
      add(prompt, missing);
    }
    add(finalPrompt, scoringCall || !described || finalJudgment?.state !== 'Answered');
  }
  return {
    canonical, digest: pipelineDigest(pipeline, prompts, candidate), pipelineEnabled: pipeline.enabled,
    counts, jobs: selected, estimatedCalls: calls, estimatedInputTokens: tokens, estimatedCostUsd: tokens * TOKEN_RATE,
    snapshot,
  };
}

function descriptionMissing(url: string, prompt: Prompt | null, evidence: ReturnType<typeof jobEvidence>,
  versions: Map<string, Map<number, Map<string, Version>>>,
) {
  if (!prompt) return false;
  const text = evidence.description.state === null ? evidence.description.text : intakeDescription(evidence.intake);
  if (!text) return true;
  const input = prepareDescriptionCheckInput(prompt, evidence.intake, text);
  if ('status' in input) return true;
  return !versions.get(url)?.get(prompt.id)?.has(inputDigest(prompt, input));
}

