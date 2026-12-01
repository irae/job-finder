import { pillsIn, usesPill } from './pills.ts';

export type Criterion = { id: number; name: string; description: string };
export type Question = {
  id: number; kind: 'noul' | 'score' | 'choice'; instructions: string; displayName?: string; yes: string; no: string;
  dealBreaker: boolean; threshold: number; criteria: Criterion[]; excludeFromFinalScore?: boolean;
};
export type PromptDraft = {
  id: number; title: string; summary: string; context: string; questions: Question[];
  archived: boolean; enabled: boolean;
};
export type Prompt = PromptDraft & { created: string; edited: string; archivedAt?: string };
export type Answer =
  | { type: 'noul'; noul: number }
  | { type: 'score'; score: number; legend: Record<number, string>; probabilities: Record<number, number>; confidence: number }
  | { type: 'choice'; choice: string; probabilities: Record<string, number>; confidence: number };
export type JevQuestion =
  | { type: 'noul'; instructions: string; criteria?: { true: string; false: string } }
  | { type: 'score'; instructions: string; criteria: string[] }
  | { type: 'choice'; instructions: string; criteria: Record<string, string | null> };

export const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
export const isId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const isProbability = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 1;

function parseCriteria(value: unknown): Criterion[] | null {
  if (!Array.isArray(value)) return null;
  const criteria: Criterion[] = [];
  const ids = new Set<number>();
  for (const item of value) {
    if (!isObject(item) || !isId(item.id) || ids.has(item.id) ||
        typeof item.name !== 'string' || typeof item.description !== 'string') return null;
    ids.add(item.id);
    criteria.push({ id: item.id, name: item.name, description: item.description });
  }
  return criteria;
}

export function parsePrompt(value: unknown): PromptDraft | null {
  if (!isObject(value)) return null;
  const { id, title, summary = '', context, archived, enabled = false } = value;
  if (!isId(id) || typeof title !== 'string' || typeof summary !== 'string' || typeof context !== 'string' ||
      typeof archived !== 'boolean' || typeof enabled !== 'boolean' || !Array.isArray(value.questions)) return null;
  const questions: Question[] = [];
  const ids = new Set<number>();
  for (const item of value.questions) {
    if (!isObject(item)) return null;
    const { id, kind, instructions, displayName, yes, no, dealBreaker, threshold, excludeFromFinalScore = false } = item;
    const criteria = parseCriteria(item.criteria);
    if (!isId(id) || ids.has(id) || (kind !== 'noul' && kind !== 'score' && kind !== 'choice') ||
        typeof instructions !== 'string' || typeof yes !== 'string' || typeof no !== 'string' ||
        typeof dealBreaker !== 'boolean' || typeof excludeFromFinalScore !== 'boolean' || !isProbability(threshold) || !criteria ||
        (displayName !== undefined && typeof displayName !== 'string')) return null;
    ids.add(id);
    questions.push({ id, kind, instructions, ...(displayName === undefined ? {} : { displayName }), yes, no, dealBreaker, threshold, criteria, excludeFromFinalScore });
  }
  return { id, title, summary, context, questions, archived, enabled };
}

export function questionIssue(question: Question) {
  if (!question.instructions.trim()) return 'Add instructions.';
  if (question.kind === 'noul') return '';
  const names = question.criteria.map(item => item.name.trim());
  const limit = question.kind === 'score' ? 10 : 255;
  if (!names.length || names.length > limit || names.some(name => !name)) {
    return question.kind === 'score' ? 'Describe 1–10 levels.' : 'Name 1–255 options.';
  }
  if (question.kind === 'choice' && new Set(names).size !== names.length) return 'Give each option a unique name.';
  return '';
}

export function promptIssues(prompt: PromptDraft) {
  return [
    !prompt.questions.length ? 'Add a question.' : '',
    ...prompt.questions.map((question, index) => {
      const issue = questionIssue(question);
      return issue ? `Question ${index + 1} · ${issue}` : '';
    }),
  ].filter(Boolean);
}

export function inboxIssues(prompt: PromptDraft) {
  return [
    prompt.archived ? 'Restore the Prompt.' : '',
    !usesPill(prompt.context, '<Job>') ? 'Insert the Job pill.' : '',
    usesPill(prompt.context, '<Outlet>') ? 'Remove the Outlet pill to use in the Pipeline.' : '',
    ...promptIssues(prompt),
  ].filter(Boolean);
}

export function finalScoreIssues(prompt: PromptDraft) {
  return [
    prompt.archived ? 'Restore the Prompt.' : '',
    !usesPill(prompt.context, '<Outlet>') ? 'Insert the Outlet pill.' : '',
    !prompt.questions.length ? 'Add a Rating question.' : '',
    prompt.questions.some(question => question.kind !== 'score') ? 'Use only Rating questions.' : '',
    ...prompt.questions.map((question, index) => {
      const issue = questionIssue(question);
      return issue ? `Question ${index + 1} · ${issue}` : '';
    }),
  ].filter(Boolean);
}

export function descriptionCheckIssues(prompt: PromptDraft) {
  const pills = pillsIn(prompt.context);
  return [
    prompt.archived ? 'Restore the Prompt.' : '',
    prompt.questions.length !== 1 || prompt.questions[0]!.kind !== 'noul' ? 'Use exactly one Yes / No question.' : '',
    !pills.has('<Job>') ? 'Insert the Job pill.' : '',
    [...pills].some(pill => pill !== '<Job>' && pill !== '<JobMetadata>') ? 'Use only the Job and Job Metadata pills.' : '',
    ...promptIssues(prompt),
  ].filter(Boolean);
}

export function jevQuestions(prompt: PromptDraft) {
  return Object.fromEntries(prompt.questions.map(question => [question.id, jevQuestion(question)]));
}

export type Result =
  | { kind: 'noul'; yes: boolean }
  | { kind: 'score'; label: string; normalized: number | null }
  | { kind: 'choice'; option: string };

export function resolveAnswer(answer: Answer, question: Question): Result {
  if (answer.type === 'noul') return { kind: 'noul', yes: answer.noul >= question.threshold };
  if (answer.type === 'choice') return { kind: 'choice', option: answer.choice };
  const lastIndex = question.criteria.length - 1;
  return { kind: 'score', label: answer.legend[Math.round(answer.score)]!, normalized: lastIndex ? answer.score / lastIndex : null };
}

export const isDealBreaker = (question: Question, answer: Answer | undefined) =>
  question.kind === 'noul' && question.dealBreaker && answer?.type === 'noul' && answer.noul < question.threshold;

export function jevQuestion(question: Question): JevQuestion {
  const instructions = question.instructions.trim();
  if (question.kind === 'noul') {
    const criteria = { true: question.yes.trim(), false: question.no.trim() };
    return criteria.true || criteria.false ? { type: 'noul', instructions, criteria } : { type: 'noul', instructions };
  }
  if (question.kind === 'score') return { type: 'score', instructions, criteria: question.criteria.map(item => item.name.trim()) };
  const options = question.criteria.map(item => [item.name.trim(), item.description.trim() || null] as const);
  options.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return { type: 'choice', instructions, criteria: Object.fromEntries(options) };
}
