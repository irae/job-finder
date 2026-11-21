type Criterion = { id: number; name: string; description: string };
type Question = {
  id: number; kind: 'noul' | 'score' | 'choice'; instructions: string; yes: string; no: string;
  dealBreaker: boolean; threshold: number; criteria: Criterion[];
};
export type PromptDraft = {
  id: number; title: string; summary: string; context: string; questions: Question[];
  archived: boolean; enabled: boolean;
};
export type Prompt = PromptDraft & { created: string; edited: string; archivedAt?: string };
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
  const { id, title, summary = '', context, archived, enabled } = value;
  if (!isId(id) || typeof title !== 'string' || typeof summary !== 'string' || typeof context !== 'string' ||
      typeof archived !== 'boolean' || typeof enabled !== 'boolean' || !Array.isArray(value.questions)) return null;
  const questions: Question[] = [];
  const ids = new Set<number>();
  for (const item of value.questions) {
    if (!isObject(item)) return null;
    const { id, kind, instructions, yes, no, dealBreaker, threshold } = item;
    const criteria = parseCriteria(item.criteria);
    if (!isId(id) || ids.has(id) || (kind !== 'noul' && kind !== 'score' && kind !== 'choice') ||
        typeof instructions !== 'string' || typeof yes !== 'string' || typeof no !== 'string' ||
        typeof dealBreaker !== 'boolean' || !isProbability(threshold) || !criteria) return null;
    ids.add(id);
    questions.push({ id, kind, instructions, yes, no, dealBreaker, threshold, criteria });
  }
  return { id, title, summary, context, questions, archived, enabled };
}

export function promptIssue(prompt: PromptDraft) {
  if (!prompt.context.includes('<Job>')) return 'Insert the Job pill.';
  if (!prompt.questions.length) return 'Add a question.';
  for (const [index, question] of prompt.questions.entries()) {
    const prefix = `Question ${index + 1} · `;
    if (!question.instructions.trim()) return prefix + 'Add instructions.';
    if (question.kind === 'noul') continue;
    const names = question.criteria.map(item => item.name.trim());
    const limit = question.kind === 'score' ? 10 : 255;
    if (!names.length || names.length > limit || names.some(name => !name)) {
      return prefix + (question.kind === 'score' ? 'Describe 1–10 levels.' : 'Name 1–255 options.');
    }
    if (question.kind === 'choice' && new Set(names).size !== names.length) return prefix + 'Give each option a unique name.';
  }
  return '';
}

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
