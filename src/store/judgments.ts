import type { DatabaseSync } from 'node:sqlite';
import type { ProfileStore } from './profile.ts';
import { jobDescriptionReader, type JobDescription } from './description.ts';
import { evaluate, inputDigest, prepare, type Outcome, type SavedAnswer } from '../judgment/evaluate.ts';
import type { Jev, JevInput } from '../judgment/jev.ts';
import { isDealBreaker, promptIssue, resolveAnswer, type Prompt, type PromptDraft } from '../judgment/prompt.ts';

export type JobState = 'Not fetched' | 'Invalid' | 'Answered' | 'Stale' | 'Not judged';
export type PromptJudgment = { prompt: Prompt; state: JobState; answer: SavedAnswer | null; evaluatedAt: string | null };
type JudgmentRow = { outcome: string; evaluated_at: string };
type JudgmentTarget = { url: string; prompt: PromptDraft };

export class JudgmentStore {
  private db: DatabaseSync;
  private profiles: ProfileStore;
  private pending = new Map<string, Promise<Outcome>>();

  constructor(db: DatabaseSync, profiles: ProfileStore) {
    this.db = db;
    this.profiles = profiles;
  }

  prompts(): Prompt[] {
    return (this.db.prepare('SELECT definition FROM prompts ORDER BY id').all() as { definition: string }[])
      .map(row => JSON.parse(row.definition) as Prompt);
  }

  savePrompt(draft: PromptDraft): Prompt | null {
    const row = this.db.prepare('SELECT definition FROM prompts WHERE id = ?').get(draft.id) as { definition: string } | undefined;
    const previous = row ? JSON.parse(row.definition) as Prompt : null;
    if (previous?.archived && draft.archived) return null;
    const now = new Date().toISOString();
    const content = (prompt: PromptDraft) => JSON.stringify([prompt.title.trim(), prompt.summary, prompt.context, prompt.questions]);
    const source = previous?.archived ? previous : draft;
    const saved: Prompt = {
      ...source, title: source.title.trim(), archived: draft.archived,
      enabled: !draft.archived && !previous?.archived && draft.enabled,
      created: previous?.created ?? now,
      edited: previous && content(previous) === content(source) ? previous.edited : now,
    };
    if (draft.archived) saved.archivedAt = previous?.archivedAt ?? now;
    else delete saved.archivedAt;
    this.db.prepare(`INSERT INTO prompts (id, definition) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET definition = excluded.definition`).run(saved.id, JSON.stringify(saved));
    return saved;
  }

  inUse() { return this.prompts().filter(prompt => prompt.enabled && !prompt.archived); }

  profile(prompts: PromptDraft[]) {
    if (!prompts.some(prompt => prompt.context.includes('<Profile>'))) return '';
    return this.profiles.selected()?.content ?? '';
  }

  starred() {
    return this.db.prepare('SELECT url, title, company FROM jobs WHERE starred = 1 AND archived = 0 ORDER BY first_seen, url').all() as
      { url: string; title: string | null; company: string | null }[];
  }

  description(url: string) { return jobDescriptionReader(this.db)(url); }

  private answeredStatement() {
    return this.db.prepare(`SELECT outcome, evaluated_at FROM judgments
      WHERE url = ? AND prompt_id = ? AND input_digest = ? AND json_extract(outcome, '$.status') = 'Answered'
      ORDER BY id DESC LIMIT 1`);
  }

  async runPreview(target: JudgmentTarget, description: JobDescription, jev: Jev): Promise<Outcome> {
    return this.record(target, prepare(target.prompt, description, this.profile([target.prompt])), jev);
  }

  previewAnswer(target: JudgmentTarget, description: JobDescription) {
    const input = prepare(target.prompt, description, this.profile([target.prompt]));
    if ('status' in input) return null;
    return this.savedAnswer(target, input, inputDigest(target.prompt, input));
  }

  private savedAnswer({ url, prompt }: JudgmentTarget, input: JevInput, digest: string): Outcome | null {
    const row = this.answeredStatement().get(url, prompt.id, digest) as JudgmentRow | undefined;
    return row ? { ...input, ...JSON.parse(row.outcome) as SavedAnswer } : null;
  }

  private saveAnswer({ url, prompt }: JudgmentTarget, digest: string, answer: SavedAnswer,
    inputTokens: number | null, outputTokens: number | null) {
    this.db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, input_tokens, output_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(url, prompt.id, JSON.stringify(prompt), digest,
      JSON.stringify(answer), new Date().toISOString(), inputTokens, outputTokens);
  }

  private async record(target: JudgmentTarget, input: ReturnType<typeof prepare>, jev: Jev): Promise<Outcome> {
    if ('status' in input) return input;
    const digest = inputDigest(target.prompt, input);
    const cached = this.savedAnswer(target, input, digest);
    if (cached) return cached;

    const key = JSON.stringify([target.url, target.prompt.id, digest]);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const evaluation = evaluate(jev, input).then((result): Outcome => {
      if (!('answer' in result)) {
        console.error(`JEV call failed for ${target.url} with Prompt ${target.prompt.id}: ${result.reason}`);
        return result;
      }
      const { answer, inputTokens, outputTokens } = result;
      this.saveAnswer(target, digest, answer, inputTokens, outputTokens);
      return { ...input, ...answer };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, evaluation);
    return evaluation;
  }

  async run(jev: Jev) {
    const prompts = this.inUse();
    const jobs = this.starred().map(job => job.url);
    const readDescription = jobDescriptionReader(this.db);
    const profile = this.profile(prompts);
    const problems: { promptId: number; reason: string }[] = [];
    const ready = prompts.filter(prompt => {
      const reason = promptIssue(prompt) || (prompt.context.includes('<Profile>') && !profile.trim() ? 'Missing Profile content.' : '');
      if (reason) problems.push({ promptId: prompt.id, reason });
      return !reason;
    });
    const report = { jobs: jobs.length, prompts: prompts.length, answered: 0, reused: 0, failed: 0, notFetched: 0, invalid: 0,
      failures: [] as { url: string; promptId: number; reason: string }[], problems };
    for (const url of jobs) {
      const description = readDescription(url)!;
      for (const prompt of ready) {
        const input = prepare(prompt, description, profile);
        if ('status' in input) {
          if (input.status === 'Not fetched') report.notFetched++;
          else if (input.status === 'Invalid') report.invalid++;
          continue;
        }
        const reused = !!this.savedAnswer({ url, prompt }, input, inputDigest(prompt, input));
        const outcome = await this.record({ url, prompt }, input, jev);
        if (outcome.status === 'Answered') report[reused ? 'reused' : 'answered']++;
        else {
          report.failed++;
          report.failures.push({ url, promptId: prompt.id, reason: 'reason' in outcome ? outcome.reason : 'Unknown failure.' });
        }
      }
    }
    return report;
  }

  reader() {
    const prompts = this.inUse();
    const profile = this.profile(prompts);
    const latest = this.db.prepare(`SELECT outcome, evaluated_at FROM judgments
      WHERE url = ? AND prompt_id = ? ORDER BY id DESC LIMIT 1`);
    const answered = this.answeredStatement();
    const lastJudged = this.db.prepare(`SELECT MAX(evaluated_at) AS at FROM judgments
      WHERE url = ? AND prompt_id IN (SELECT value FROM json_each(?))`);
    const promptIds = JSON.stringify(prompts.map(prompt => prompt.id));
    const readDescription = jobDescriptionReader(this.db);
    return (url: string) => {
      const description = readDescription(url)!;
      let dealBreaker = false;
      const judgments = prompts.map((prompt): PromptJudgment => {
        if (description.state) return { prompt, state: description.state, answer: null, evaluatedAt: null };
        const newest = latest.get(url, prompt.id) as JudgmentRow | undefined;
        if (!newest) return { prompt, state: 'Not judged', answer: null, evaluatedAt: null };
        const input = prepare(prompt, description, profile);
        const current = 'status' in input ? undefined : answered.get(url, prompt.id, inputDigest(prompt, input)) as JudgmentRow | undefined;
        const row = current ?? newest;
        const answer = JSON.parse(row.outcome) as SavedAnswer;
        if (current) dealBreaker ||= prompt.questions.some(question => isDealBreaker(question, answer.answers[question.id]));
        return { prompt, state: current ? 'Answered' : 'Stale', answer, evaluatedAt: row.evaluated_at };
      });
      const ratings = judgments.flatMap(({ prompt, state, answer }) => prompt.questions.flatMap(question => {
        const raw = answer?.answers[question.id];
        if (raw?.type !== 'score' || question.kind !== 'score') return [];
        const { normalized } = resolveAnswer(raw, question) as { normalized: number | null };
        return normalized === null ? [] : [{ normalized, stale: state === 'Stale' }];
      }));
      return {
        state: description.state,
        judgments,
        dealBreaker,
        incomplete: !!description.state || judgments.some(judgment => judgment.state === 'Not judged'),
        finalScore: ratings.length ? Math.round(100 * ratings.reduce((sum, rating) => sum + rating.normalized, 0) / ratings.length) : null,
        finalScoreStale: ratings.some(rating => rating.stale),
        lastJudged: (lastJudged.get(url, promptIds) as { at: string | null }).at,
      };
    };
  }
}
