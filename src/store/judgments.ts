import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { evaluate, inputDigest, prepare, type Outcome } from '../judgment/evaluate.ts';
import type { Jev } from '../judgment/jev.ts';
import type { Prompt, PromptDraft } from '../judgment/prompt.ts';

type SavedOutcome = Exclude<Outcome, { status: 'Answered' }> | Pick<Extract<Outcome, { status: 'Answered' }>, 'status' | 'model' | 'answers'>;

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

  savePrompt(draft: PromptDraft): Prompt {
    const row = this.db.prepare('SELECT definition FROM prompts WHERE id = ?').get(draft.id) as { definition: string } | undefined;
    const previous = row ? JSON.parse(row.definition) as Prompt : null;
    const now = new Date().toISOString();
    const saved = {
      ...draft, title: draft.title.trim(), enabled: !draft.archived && !previous?.archived && draft.enabled,
      created: previous?.created ?? now, edited: now,
      ...(draft.archived ? { archivedAt: previous?.archivedAt ?? now } : {}),
    };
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

  private jobs() {
    return (this.db.prepare('SELECT url FROM jobs ORDER BY first_seen, url').all() as { url: string }[])
      .map(job => job.url);
  }

  previewJobs() {
    return this.db.prepare(`SELECT jobs.url, jobs.title, jobs.company,
      CASE WHEN job_pages.status BETWEEN 200 AND 299 AND length(job_pages.body) > 0 THEN 1 ELSE 0 END AS ready
      FROM jobs LEFT JOIN job_pages USING(url) ORDER BY jobs.last_seen DESC, jobs.url`).all()
      .map(({ url, title, company, ready }) => ({ url, title, company, ready: !!ready }));
  }

  previewPage(url: string) {
    if (!this.db.prepare('SELECT 1 FROM jobs WHERE url = ?').get(url)) return null;
    return this.pageReader()(url);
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

  inbox() {
    const prompts = this.enabled();
    if (!prompts.length) return [];
    const profile = this.profile(prompts);
    const latest = this.db.prepare(`SELECT input_digest, outcome FROM judgments
      WHERE url = ? AND prompt_id = ? ORDER BY id DESC LIMIT 1`);
    const readPage = this.pageReader();
    return this.jobs().map(url => {
      const dealBreakers: { promptId: number; questionId: number }[] = [];
      let page: string | undefined;
      const groups = prompts.map(prompt => {
        const saved = latest.get(url, prompt.id) as { input_digest: string | null; outcome: string } | undefined;
        if (!saved) return { promptId: prompt.id, stale: false, outcome: null };
        const input = prepare(prompt, page ??= readPage(url), profile);
        const digest = 'reason' in input ? null : inputDigest(prompt, input);
        const stored = JSON.parse(saved.outcome) as SavedOutcome;
        const stale = digest !== saved.input_digest || ('reason' in input && (stored.status !== 'Skipped' || stored.reason !== input.reason));
        const outcome = stale ? null : stored;
        if (outcome?.status === 'Answered') {
          for (const question of prompt.questions) {
            const answer = outcome.answers[question.id];
            if (question.kind === 'noul' && question.dealBreaker && answer?.type === 'noul' &&
                answer.noul < question.threshold) dealBreakers.push({ promptId: prompt.id, questionId: question.id });
          }
        }
        return { promptId: prompt.id, stale, outcome };
      });
      return { url, groups, dealBreakers };
    });
  }
}
