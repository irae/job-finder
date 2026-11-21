import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { evaluate, inputDigest, prepare, type Outcome } from '../judgment/evaluate.ts';
import type { Jev } from '../judgment/jev.ts';
import { isDealBreaker, type Prompt, type PromptDraft } from '../judgment/prompt.ts';

export type SavedOutcome = Exclude<Outcome, { status: 'Answered' }> | Pick<Extract<Outcome, { status: 'Answered' }>, 'status' | 'model' | 'answers'>;

export class JudgmentStore {
  private db: DatabaseSync;
  private profilePath: string;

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

  page(url: string) { return this.pageReader()(url); }

  private jobs() {
    return (this.db.prepare('SELECT url FROM jobs ORDER BY first_seen, url').all() as { url: string }[])
      .map(job => job.url);
  }

  private pageReader() {
    const query = this.db.prepare('SELECT body FROM job_pages WHERE url = ? AND status BETWEEN 200 AND 299');
    return (url: string) => {
      const row = query.get(url) as { body: Uint8Array } | undefined;
      return row ? Buffer.from(row.body).toString('utf8') : '';
    };
  }

  async run(jev: Jev) {
    const prompts = this.enabled();
    const jobs = this.jobs();
    if (!prompts.length) return { jobs: jobs.length, prompts: 0, results: [] };
    const readPage = this.pageReader();
    const profile = this.profile(prompts);
    const save = this.db.prepare(`INSERT INTO judgments (url, prompt_id, definition, input_digest, outcome, evaluated_at)
      VALUES (?, ?, ?, ?, ?, ?)`);
    const results: { url: string; promptId: number; status: Outcome['status']; reason?: string }[] = [];
    const definitions = prompts.map(prompt => ({ prompt, definition: JSON.stringify(prompt) }));
    for (const url of jobs) {
      const page = readPage(url);
      for (const { prompt, definition } of definitions) {
        const input = prepare(prompt, page, profile);
        const result = await evaluate(jev, input);
        const outcome: SavedOutcome = result.status === 'Answered'
          ? { status: result.status, model: result.model, answers: result.answers } : result;
        const digest = 'reason' in input ? null : inputDigest(prompt, input);
        save.run(url, prompt.id, definition, digest, JSON.stringify(outcome), new Date().toISOString());
        results.push({ url, promptId: prompt.id, status: outcome.status, ...('reason' in outcome ? { reason: outcome.reason } : {}) });
      }
    }
    return { jobs: jobs.length, prompts: prompts.length, results };
  }

  private judge() {
    const prompts = this.enabled();
    const profile = this.profile(prompts);
    const latest = this.db.prepare(`SELECT input_digest, outcome, evaluated_at FROM judgments
      WHERE url = ? AND prompt_id = ? ORDER BY id DESC LIMIT 1`);
    const readPage = this.pageReader();
    return (url: string) => {
      const dealBreakers: { promptId: number; questionId: number }[] = [];
      let page: string | undefined;
      const groups = prompts.map(prompt => {
        const saved = latest.get(url, prompt.id) as { input_digest: string | null; outcome: string; evaluated_at: string } | undefined;
        if (!saved) return { prompt, state: 'missing' as const, outcome: null, evaluatedAt: null };
        const input = prepare(prompt, page ??= readPage(url), profile);
        const digest = 'reason' in input ? null : inputDigest(prompt, input);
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
