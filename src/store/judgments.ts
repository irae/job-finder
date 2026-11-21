import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { jobDescriptionReader } from './description.ts';
import { evaluate, inputDigest, prepare, type Outcome } from '../judgment/evaluate.ts';
import type { Jev, JevInput } from '../judgment/jev.ts';
import { isDealBreaker, type Prompt, type PromptDraft } from '../judgment/prompt.ts';

type SavedAnswer = Pick<Extract<Outcome, { status: 'Answered' }>, 'status' | 'model' | 'answers'>;
export type SavedOutcome = Exclude<Outcome, { status: 'Answered' }> | SavedAnswer;
type JudgmentRow = { id: number; input_digest: string | null; outcome: string; evaluated_at: string; in_inbox: number };
type RecordedOutcome = { rowId: number; outcome: Outcome };

export class JudgmentStore {
  private db: DatabaseSync;
  private profilePath: string;
  private pending = new Map<string, Promise<RecordedOutcome>>();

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

  private answeredQuery(inboxOnly = false) {
    return this.db.prepare(`SELECT id, input_digest, outcome, evaluated_at, in_inbox FROM judgments
      WHERE url = ? AND prompt_id = ? AND input_digest = ? AND json_extract(outcome, '$.status') = 'Answered'
      ${inboxOnly ? 'AND in_inbox = 1' : ''} ORDER BY id DESC LIMIT 1`);
  }

  preview(url: string, prompt: PromptDraft, description: string, jev: Jev, lookupOnly: boolean) {
    const input = prepare(prompt, description, this.profile([prompt]));
    if (!lookupOnly) return this.record(url, prompt, input, jev);
    if ('reason' in input) return null;
    return this.savedAnswer(url, prompt, input, inputDigest(prompt, input))?.outcome ?? null;
  }

  private savedAnswer(url: string, prompt: PromptDraft, input: JevInput, digest: string): RecordedOutcome | null {
    const row = this.answeredQuery().get(url, prompt.id, digest) as JudgmentRow | undefined;
    return row ? { rowId: row.id, outcome: { ...input, ...JSON.parse(row.outcome) as SavedAnswer } } : null;
  }

  private async record(url: string, prompt: PromptDraft, input: ReturnType<typeof prepare>, jev: Jev, inbox = false): Promise<Outcome> {
    const save = (outcome: SavedOutcome, digest: string | null, inputTokens: number | null = null, outputTokens: number | null = null) =>
      Number(this.db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at, input_tokens, output_tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(url, prompt.id, JSON.stringify(prompt), digest,
        JSON.stringify(outcome), new Date().toISOString(), inputTokens, outputTokens).lastInsertRowid);
    let recorded: RecordedOutcome;
    if ('reason' in input) {
      const outcome = { status: 'Skipped', reason: input.reason } as const;
      recorded = { rowId: save(outcome, null), outcome };
    } else {
      const digest = inputDigest(prompt, input);
      const cached = this.savedAnswer(url, prompt, input, digest);
      if (cached) recorded = cached;
      else {
        const key = JSON.stringify([url, prompt.id, digest]);
        let pending = this.pending.get(key);
        if (!pending) {
          pending = evaluate(jev, input).then(result => {
            if (result.status !== 'Answered') return { rowId: save(result, digest), outcome: result };
            const { status, model, answers, inputTokens, outputTokens } = result;
            const answer = { status, model, answers };
            return { rowId: save(answer, digest, inputTokens, outputTokens), outcome: { ...input, ...answer } };
          }).finally(() => this.pending.delete(key));
          this.pending.set(key, pending);
        }
        recorded = await pending;
      }
    }
    if (inbox) this.db.prepare('UPDATE judgments SET in_inbox = 1 WHERE id = ? AND in_inbox = 0').run(recorded.rowId);
    return recorded.outcome;
  }

  async run(jev: Jev) {
    const prompts = this.enabled();
    const jobs = this.jobs();
    if (!prompts.length) return { jobs: jobs.length, prompts: 0, results: [] };
    const readDescription = this.descriptionReader();
    const profile = this.profile(prompts);
    const results: { url: string; promptId: number; status: Outcome['status']; reason?: string }[] = [];
    for (const url of jobs) {
      const description = readDescription(url);
      for (const prompt of prompts) {
        const outcome = await this.record(url, prompt, prepare(prompt, description, profile), jev, true);
        results.push({ url, promptId: prompt.id, status: outcome.status, ...('reason' in outcome ? { reason: outcome.reason } : {}) });
      }
    }
    return { jobs: jobs.length, prompts: prompts.length, results };
  }

  private judge() {
    const prompts = this.enabled();
    const profile = this.profile(prompts);
    const latest = this.db.prepare(`SELECT input_digest, outcome, evaluated_at FROM judgments
      WHERE url = ? AND prompt_id = ? AND in_inbox = 1 ORDER BY id DESC LIMIT 1`);
    const answered = this.answeredQuery(true);
    const readDescription = this.descriptionReader();
    return (url: string) => {
      const dealBreakers: { promptId: number; questionId: number }[] = [];
      let description: string | undefined;
      const groups = prompts.map(prompt => {
        const last = latest.get(url, prompt.id) as Pick<JudgmentRow, 'input_digest' | 'outcome' | 'evaluated_at'> | undefined;
        if (!last) return { prompt, state: 'missing' as const, outcome: null, evaluatedAt: null };
        const input = prepare(prompt, description ??= readDescription(url), profile);
        const digest = 'reason' in input ? null : inputDigest(prompt, input);
        const saved = (digest === null ? undefined : answered.get(url, prompt.id, digest) as JudgmentRow | undefined) ?? last;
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
