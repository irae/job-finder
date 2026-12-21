import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { prepareDescriptionCheckInput } from '../judgment/description-check.ts';
import { inputDigest, type JobEvidence } from '../judgment/inputs.ts';
import type { Prompt } from '../judgment/prompt.ts';
import type { PipelineConfigSnapshot } from '../pipeline/engine.ts';
import { intakeDescription, jobEvidenceReader } from '../store/description.ts';
import { Inbox } from '../store/inbox.ts';
import type { JudgmentStore } from '../store/judgments.ts';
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

const TOKEN_RATE = 0.042 / 1_000_000;
const DEFAULT_INPUT_TOKENS = 3000;

function chosenBuckets(canonical: string) {
  return canonical === 'all' ? null : new Set(canonical.split(','));
}

export async function projectSelection(db: DatabaseSync, judgments: JudgmentStore, canonical: string): Promise<RunProjection> {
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
  const averages = new Map<number, number>();
  if (boundIds.length) {
    const rows = db.prepare(`SELECT prompt_id, AVG(input_tokens) AS avg FROM judgments
      WHERE prompt_id IN (SELECT value FROM json_each(?)) AND json_extract(outcome, '$.status') = 'Answered' AND input_tokens IS NOT NULL
      GROUP BY prompt_id`).all(JSON.stringify(boundIds)) as { prompt_id: number; avg: number | null }[];
    for (const row of rows) if (row.avg !== null) averages.set(row.prompt_id, row.avg);
  }
  const evidence = jobEvidenceReader(db);
  const answered = db.prepare(`SELECT 1 FROM judgments
    WHERE url = ? AND prompt_id = ? AND input_digest = ? AND json_extract(outcome, '$.status') = 'Answered' LIMIT 1`);
  const counts = emptyCounts();
  const selected: SelectedJob[] = [];
  const include = chosenBuckets(canonical);
  let calls = 0;
  let tokens = 0;
  for (const job of new Inbox(db, scoring, finalPrompt, candidate, false).selection()) {
    const invalid = job.state === 'Invalid';
    const missingScore = job.state === null && job.upstream.some(item => !item.answered);
    const missingFinal = job.state === null && !!job.final && !job.final.answered;
    const stale = job.upstream.some(item => item.answered && !item.current) || (!!job.final?.answered && !job.final.current);
    const failedUnchecked = job.state === 'Unchecked' && job.attempted && !job.untouched;
    const buckets: SelectionBucket[] = [];
    if (!invalid && !job.stopped && job.untouched) buckets.push('not-run');
    if (!invalid && !job.stopped && (missingScore || missingFinal || job.requiredError || failedUnchecked)) buckets.push('incomplete');
    if (!invalid && !job.stopped && stale) buckets.push('stale');
    if (job.stopped) buckets.push('stopped');
    if (invalid) buckets.push('invalid');
    for (const bucket of buckets) counts[bucket]++;
    counts.all++;
    if (include && !buckets.some(bucket => include.has(bucket))) continue;
    selected.push({ url: job.url, title: job.title, company: job.company });
    const add = (prompt: Prompt | null, missing: boolean) => {
      if (!prompt || !missing) return;
      calls++;
      tokens += averages.get(prompt.id) ?? DEFAULT_INPUT_TOKENS;
    };
    add(descriptionPrompt, !!descriptionPrompt && descriptionMissing(job.url, descriptionPrompt, evidence(job.url)!, answered));
    const scoringCall = job.upstream.some(item => !item.current);
    for (const [index, prompt] of scoring.entries()) add(prompt, !job.upstream[index]!.current);
    add(finalPrompt, scoringCall || !job.final?.current);
  }
  return {
    canonical, digest: pipelineDigest(pipeline, prompts, candidate), pipelineEnabled: pipeline.enabled,
    counts, jobs: selected, estimatedCalls: calls, estimatedInputTokens: tokens, estimatedCostUsd: tokens * TOKEN_RATE,
    snapshot,
  };
}

function descriptionMissing(url: string, prompt: Prompt, evidence: JobEvidence, answered: StatementSync) {
  const text = evidence.description.state === null ? evidence.description.text : intakeDescription(evidence.intake);
  if (!text) return true;
  const input = prepareDescriptionCheckInput(prompt, evidence.intake, text);
  if ('status' in input) return true;
  return !answered.get(url, prompt.id, inputDigest(prompt, input));
}
