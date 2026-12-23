import { createHash } from 'node:crypto';
import type { SavedAnswer } from './evaluate.ts';
import { JEV_MODEL, type JevInput } from './jev.ts';
import { renderJobMetadata } from './job-metadata.ts';
import { contextParts, isPill, PILLS, pillsIn, type CandidateDocuments, type JobEvidence, type Pill } from './pills.ts';
import { jevQuestions, promptIssues, resolveAnswer, type PromptDraft } from './prompt.ts';

export type { CandidateDocuments, JobEvidence } from './pills.ts';
export type Unanswered = { status: 'Unchecked' | 'Invalid' | 'Not judged' | 'Failed'; reason: string };
export type CapturedInputIdentities = {
  uniquePromptDigest: string;
  descriptionDigest: string | null;
  jobMetadataDigest: string | null;
  outletDigest: string | null;
  outletRecipe: string | null;
};
export type AnswerSortFacts = {
  noulProbabilities: Record<number, number> | null;
  normalizedRatings: Record<number, number> | null;
};

const candidatePills = PILLS.filter(pill => pill.scope === 'candidate');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const digest = (material: unknown[]) => sha256(JSON.stringify(material));

export async function loadCandidate(prompts: PromptDraft[], load: { [K in keyof CandidateDocuments]: () => Promise<CandidateDocuments[K]> }) {
  const used = new Set(prompts.flatMap(prompt => [...pillsIn(prompt.context)]));
  return Object.fromEntries(await Promise.all(candidatePills.map(async pill =>
    [pill.document, used.has(pill.token) ? await load[pill.document]() : '']))) as CandidateDocuments;
}

export function readinessIssues(prompt: PromptDraft, candidate: CandidateDocuments) {
  const used = pillsIn(prompt.context);
  return [
    ...promptIssues(prompt),
    ...candidatePills.filter(pill => used.has(pill.token) && !candidate[pill.document].trim()).map(pill => pill.missing),
  ];
}

export function prepareInput(prompt: PromptDraft, job: JobEvidence, candidate: CandidateDocuments): JevInput | Unanswered {
  const { description } = job;
  if (description.state) {
    return { status: description.state, reason: description.state === 'Invalid'
      ? 'The Job has no usable description.' : 'The Job has no checked description yet.' };
  }
  const [issue] = readinessIssues(prompt, candidate);
  if (issue) return { status: 'Not judged', reason: issue };
  const fetched = { ...job, description };
  const expand = (pill: Pill) => pill.scope === 'job' ? pill.expand(fetched) : candidate[pill.document];
  return {
    state: contextParts(prompt.context).map(part => isPill(part) ? expand(PILLS.find(pill => pill.token === part)!) : part).join(''),
    questions: jevQuestions(prompt),
  };
}

export function inputDigest(prompt: PromptDraft, input: JevInput) {
  return digest([JEV_MODEL, prompt.context, input]);
}

export function uniquePromptDigest(prompt: PromptDraft, candidate: CandidateDocuments) {
  const used = pillsIn(prompt.context);
  const otherDocuments = candidatePills.filter(pill => pill.token !== '<Profile>' && used.has(pill.token))
    .map(pill => candidate[pill.document]);
  return digest([JEV_MODEL, prompt.context, jevQuestions(prompt), used.has('<Profile>') ? candidate.profile : '', ...otherDocuments]);
}

export function jobEvidenceDigests({ description, intake }: JobEvidence) {
  return { description: description.text === null ? null : sha256(description.text), jobMetadata: sha256(renderJobMetadata(intake)) };
}

export function captureInputIdentities(prompt: PromptDraft, job: JobEvidence, candidate: CandidateDocuments): CapturedInputIdentities {
  const used = pillsIn(prompt.context);
  const evidence = jobEvidenceDigests(job);
  return {
    uniquePromptDigest: uniquePromptDigest(prompt, candidate),
    descriptionDigest: used.has('<Job>') ? evidence.description : null,
    jobMetadataDigest: used.has('<JobMetadata>') ? evidence.jobMetadata : null,
    outletDigest: used.has('<Outlet>') ? sha256(job.outlet ?? '') : null,
    outletRecipe: used.has('<Outlet>') ? job.outletRecipe ?? null : null,
  };
}

export function answerSortFacts(prompt: PromptDraft, answer: SavedAnswer): AnswerSortFacts {
  const noulProbabilities: Record<number, number> = {};
  const normalizedRatings: Record<number, number> = {};
  for (const question of prompt.questions) {
    const raw = answer.answers[question.id];
    if (!raw || raw.type !== question.kind) continue;
    if (raw.type === 'noul') noulProbabilities[question.id] = raw.noul;
    else if (raw.type === 'score') {
      const resolved = resolveAnswer(raw, question);
      if (resolved.kind === 'score' && resolved.normalized !== null) normalizedRatings[question.id] = resolved.normalized;
    }
  }
  return {
    noulProbabilities: Object.keys(noulProbabilities).length ? noulProbabilities : null,
    normalizedRatings: Object.keys(normalizedRatings).length ? normalizedRatings : null,
  };
}
