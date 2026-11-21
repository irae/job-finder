import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { jobDescriptionReader } from './description.ts';
import { evaluate, inputDigest, prepare, type Outcome, type SavedAnswer } from '../judgment/evaluate.ts';
import type { Jev, JevInput } from '../judgment/jev.ts';
import { isDealBreaker, type Prompt, type PromptDraft } from '../judgment/prompt.ts';

export type SavedOutcome = Exclude<Outcome, { status: 'Answered' }> | SavedAnswer;
type JudgmentRow = { id: number; input_digest: string | null; outcome: string; evaluated_at: string };
type RecordedJudgment = { judgmentId: number; outcome: Outcome };
type JudgmentTarget = { url: string; prompt: PromptDraft };

export class JudgmentStore {
  private db: DatabaseSync;
  private profilePath: string;
  private pending = new Map<string, Promise<RecordedJudgment>>();

  constructor(db: DatabaseSync, dataDir: string, profilePath = 'profile/profile-draft.md') {
    this.db = db;
    this.profilePath = resolve(dataDir, profilePath);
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

  private enabled() { return this.prompts().filter(prompt => prompt.enabled && !prompt.archived); }

  profile(prompts: PromptDraft[]) {
    if (!prompts.some(prompt => prompt.context.includes('<Profile>'))) return '';
    try { return readFileSync(this.profilePath, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  starred() {
    return this.db.prepare('SELECT url, title, company FROM jobs WHERE starred = 1 ORDER BY first_seen, url').all() as
      { url: string; title: string | null; company: string | null }[];
  }

  description(url: string) { return this.descriptionReader()(url); }

  private jobs() {
    return (this.db.prepare('SELECT url FROM jobs ORDER BY first_seen, url').all() as { url: string }[])
      .map(job => job.url);
  }

  private descriptionReader() {
    const read = jobDescriptionReader(this.db);
    return (url: string) => read(url)?.text ?? '';
  }

  private answeredStatement(scope: 'history' | 'inbox') {
    return this.db.prepare(`SELECT id, input_digest, outcome, evaluated_at FROM judgments
      WHERE url = ? AND prompt_id = ? AND input_digest = ? AND json_extract(outcome, '$.status') = 'Answered'
      ${scope === 'inbox' ? 'AND in_inbox = 1' : ''} ORDER BY id DESC LIMIT 1`);
  }

  async runPreview(target: JudgmentTarget, description: string, jev: Jev): Promise<Outcome> {
    const input = prepare(target.prompt, description, this.profile([target.prompt]));
    return (await this.record(target, input, jev)).outcome;
  }

  previewAnswer(target: JudgmentTarget, description: string) {
    const input = prepare(target.prompt, description, this.profile([target.prompt]));
    if ('reason' in input) return null;
    return this.savedAnswer(target, input, inputDigest(target.prompt, input))?.outcome ?? null;
  }

  private savedAnswer({ url, prompt }: JudgmentTarget, input: JevInput, digest: string): RecordedJudgment | null {
    const row = this.answeredStatement('history').get(url, prompt.id, digest) as JudgmentRow | undefined;
    return row ? { judgmentId: row.id, outcome: { ...input, ...JSON.parse(row.outcome) as SavedAnswer } } : null;
  }

  private saveJudgment({ url, prompt }: JudgmentTarget, digest: string | null, outcome: SavedOutcome,
    inputTokens: number | null = null, outputTokens: number | null = null) {
    return Number(this.db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, input_tokens, output_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(url, prompt.id, JSON.stringify(prompt), digest,
      JSON.stringify(outcome), new Date().toISOString(), inputTokens, outputTokens).lastInsertRowid);
  }

  private async record(target: JudgmentTarget, input: ReturnType<typeof prepare>, jev: Jev): Promise<RecordedJudgment> {
    if ('reason' in input) {
      const outcome = { status: 'Skipped', reason: input.reason } as const;
      return { judgmentId: this.saveJudgment(target, null, outcome), outcome };
    }
    const digest = inputDigest(target.prompt, input);
    const cached = this.savedAnswer(target, input, digest);
    if (cached) return cached;

    const key = JSON.stringify([target.url, target.prompt.id, digest]);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const evaluation = evaluate(jev, input).then(result => {
      if (!('answer' in result)) return { judgmentId: this.saveJudgment(target, digest, result), outcome: result };
      const { answer, inputTokens, outputTokens } = result;
      return { judgmentId: this.saveJudgment(target, digest, answer, inputTokens, outputTokens), outcome: { ...input, ...answer } };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, evaluation);
    return evaluation;
  }

  async run(jev: Jev) {
    const prompts = this.enabled();
    const jobs = this.jobs();
    if (!prompts.length) return { jobs: jobs.length, prompts: 0, results: [] };
    const readDescription = this.descriptionReader();
    const profile = this.profile(prompts);
    const results: { url: string; promptId: number; status: Outcome['status']; reason?: string }[] = [];
    const adopt = this.db.prepare('UPDATE judgments SET in_inbox = 1 WHERE id = ? AND in_inbox = 0');
    for (const url of jobs) {
      const description = readDescription(url);
      for (const prompt of prompts) {
        const { judgmentId, outcome } = await this.record({ url, prompt }, prepare(prompt, description, profile), jev);
        adopt.run(judgmentId);
        results.push({ url, promptId: prompt.id, status: outcome.status, ...('reason' in outcome ? { reason: outcome.reason } : {}) });
      }
    }
    return { jobs: jobs.length, prompts: prompts.length, results };
  }

  private judge() {
    const prompts = this.enabled();
    const profile = this.profile(prompts);
    const latest = this.db.prepare(`SELECT id, input_digest, outcome, evaluated_at FROM judgments
      WHERE url = ? AND prompt_id = ? AND in_inbox = 1 ORDER BY id DESC LIMIT 1`);
    const answered = this.answeredStatement('inbox');
    const readDescription = this.descriptionReader();
    return (url: string) => {
      const dealBreakers: { promptId: number; questionId: number }[] = [];
      let description: string | undefined;
      const groups = prompts.map(prompt => {
        const latestAdopted = latest.get(url, prompt.id) as JudgmentRow | undefined;
        if (!latestAdopted) return { prompt, state: 'missing' as const, outcome: null, evaluatedAt: null };
        const input = prepare(prompt, description ??= readDescription(url), profile);
        const digest = 'reason' in input ? null : inputDigest(prompt, input);
        const matchingAnswer = digest === null ? undefined : answered.get(url, prompt.id, digest) as JudgmentRow | undefined;
        const saved = matchingAnswer ?? latestAdopted;
        const stored = JSON.parse(saved.outcome) as SavedOutcome;
        const stale = digest !== saved.input_digest || ('reason' in input && (stored.status !== 'Skipped' || stored.reason !== input.reason));
        const outcome = stale ? null : stored;
        if (outcome?.status === 'Answered') {
          for (const question of prompt.questions) {
            if (isDealBreaker(question, outcome.answers[question.id])) dealBreakers.push({ promptId: prompt.id, questionId: question.id });
          }
        }
        return { prompt, state: stale ? 'stale' as const : 'current' as const, outcome, evaluatedAt: saved.evaluated_at };
      });
      return { url, groups, dealBreakers };
    };
  }

  inbox() {
    const judge = this.judge();
    return this.jobs().map(url => {
      const { groups, dealBreakers } = judge(url);
      return { url, groups: groups.map(({ prompt, ...group }) => ({ promptId: prompt.id, ...group })), dealBreakers };
    });
  }

  forJob(url: string) {
    return this.judge()(url).groups;
  }
}
