import { createHash } from 'node:crypto';
import { JEV_MODEL, type JevInput } from './jev.ts';
import { contextParts, isPill, PILLS, pillsIn, type CandidateDocuments, type JobEvidence, type Pill } from './pills.ts';
import { jevQuestions, promptIssues, type PromptDraft } from './prompt.ts';

export type { CandidateDocuments, JobEvidence } from './pills.ts';
export type Unanswered = { status: 'Not fetched' | 'Invalid' | 'Not judged' | 'Failed'; reason: string };

const candidatePills = PILLS.filter(pill => pill.scope === 'candidate');
const digest = (material: unknown[]) => createHash('sha256').update(JSON.stringify(material)).digest('hex');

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
      ? 'The Job Page has no usable description.' : 'The Job Page has not been fetched yet.' };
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
