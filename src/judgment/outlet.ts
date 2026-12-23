import { createHash } from 'node:crypto';
import type { SavedAnswer } from './evaluate.ts';
import { answerSortFacts } from './inputs.ts';
import type { Answer } from './prompt.ts';
import type { PromptJudgment } from '../store/judgments.ts';
import { detailedJudgmentLines, type DetailedRow } from './detailed.ts';
import { renderRating } from './outlet/rating.ts';
import { renderSingleChoice } from './outlet/single-choice.ts';
import { renderYesNo } from './outlet/yes-no.ts';

export type OutletSource = { judgment: PromptJudgment; answerDigest: string | null };
export type OutletEvidence = { outletDigest: string | null; outletRecipe: string | null };

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const recipePart = (material: unknown) => createHash('sha256').update(JSON.stringify(material)).digest('base64url').slice(0, 22);
const includedQuestions = (judgment: Pick<PromptJudgment, 'prompt'>) => judgment.prompt.questions.filter(question => !question.excludeFromFinalScore);

const renderResult = (row: DetailedRow) =>
  row.detail?.type === 'noul' ? renderYesNo(row, row.detail)
  : row.detail?.type === 'choice' ? renderSingleChoice(row, row.detail)
  : row.detail?.type === 'score' ? renderRating(row, row.detail)
  : `Result: ${row.result}`;

export function renderOutlet(judgments: PromptJudgment[]) {
  const ordered = [...judgments].sort((a, b) => a.prompt.id - b.prompt.id);
  const included = ordered.map(judgment => ({ ...judgment, prompt: { ...judgment.prompt, questions: includedQuestions(judgment) } }));
  return detailedJudgmentLines(included).rows.map(row => [
    `## ${row.displayName}`,
    ...row.instructions ? [row.instructions.trim()] : [],
    renderResult(row),
  ].join('\n\n')).join('\n\n');
}

export const outletDigest = (text: string) => sha256(text);

export const answerDigest = (outcome: string, definition: string) => sha256(JSON.stringify([outcome, definition]));

export type RecipeSource = {
  judgment: Pick<PromptJudgment, 'prompt' | 'state'> & { answer?: SavedAnswer | null };
  answerDigest: string | null;
  noul?: () => Record<number, number> | null;
};

const placeholders: Record<'score' | 'choice', Answer> = {
  score: { type: 'score', score: 0, legend: { 0: '' }, probabilities: {}, confidence: 0 },
  choice: { type: 'choice', choice: '', probabilities: {}, confidence: 0 },
};

// A recipe has three digests. The first proves equal renderOutlet text only while the renderer's output is a function of exactly
// these inputs; change the version when renderOutlet or its helpers print anything differently, so stored recipes stop matching.
// The second names the answers and included Questions. The third renders the Outlet with every answer reduced to what
// configuration can change in the text: whether a Yes / No probability meets the Threshold. Both are left out when an answer is
// Stale. Otherwise JEV-facing configuration is the same on both sides, so with equal answers the text is equal exactly when
// the third digest is.
export function outletRecipeParts(sources: RecipeSource[], printedCache?: Map<string, string>) {
  const ordered = sources.toSorted((a, b) => a.judgment.prompt.id - b.judgment.prompt.id);
  const evidence = ordered.map(({ judgment, answerDigest }) => answerDigest ?? judgment.state);
  const current = !ordered.some(({ judgment, answerDigest }) => answerDigest !== null && judgment.state === 'Stale');
  const full = () => recipePart(['outlet-2', ordered.map(({ judgment }, i) => [judgment.prompt.id, includedQuestions(judgment), evidence[i]])]);
  const answers = () => current ? recipePart(['outlet-2', ordered.map(({ judgment }, i) =>
    [judgment.prompt.id, includedQuestions(judgment).map(question => question.id), evidence[i]])]) : undefined;
  const printed = () => {
    if (!current) return undefined;
    const reduced = ordered.map(({ judgment: { prompt, state, answer }, answerDigest, noul }): PromptJudgment => {
      if (answerDigest === null) return { prompt, state, answer: null, evaluatedAt: null };
      const probabilities = noul ? noul() : answer ? answerSortFacts(prompt, answer).noulProbabilities : null;
      const answers = Object.fromEntries(prompt.questions.flatMap((question): [number, Answer][] => {
        if (question.kind !== 'noul') return [[question.id, placeholders[question.kind]]];
        const probability = probabilities?.[question.id];
        return probability === undefined ? [] : [[question.id, { type: 'noul', noul: probability >= question.threshold ? 1 : -1 }]];
      }));
      return { prompt, state: 'Answered', answer: { status: 'Answered', model: '', answers }, evaluatedAt: null };
    });
    const key = JSON.stringify(reduced.map(judgment => [judgment.prompt.id, judgment.state, judgment.answer?.answers ?? null]));
    let digest = printedCache?.get(key);
    if (digest === undefined) {
      digest = recipePart(renderOutlet(reduced));
      printedCache?.set(key, digest);
    }
    return digest;
  };
  return { full, answers, printed };
}

type RecipeParts = ReturnType<typeof outletRecipeParts>;

export function outletRecipe(sources: RecipeSource[]) {
  const { full, answers, printed } = outletRecipeParts(sources);
  return [full(), answers(), printed()].filter(part => part !== undefined).join(' ');
}

const partsOf = (recipe: string): RecipeParts => {
  const [full, answers, printed] = recipe.split(' ');
  return { full: () => full!, answers: () => answers, printed: () => printed };
};

export function outletEvidenceMatches(stored: OutletEvidence, current: { recipe: string | RecipeParts | null; render: () => string }) {
  const [full, answers, printed] = stored.outletRecipe?.split(' ') ?? [];
  const recipe = typeof current.recipe === 'string' ? partsOf(current.recipe) : current.recipe;
  if (recipe && full !== undefined && full === recipe.full()) return true;
  if (recipe && answers !== undefined && answers === recipe.answers()) return printed === recipe.printed();
  return stored.outletDigest !== null && stored.outletDigest === outletDigest(current.render());
}
