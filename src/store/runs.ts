import type { DatabaseSync } from 'node:sqlite';

export type RunCall = {
  url: string; promptId: number; promptTitle: string; evaluatedAt: string; durationMs: number;
  inputTokens: number | null; outputTokens: number | null; outcome: string;
};
export type RunSummary = {
  kind: 'run' | 'preview' | 'single'; scope: string; startedAt: string; endedAt: string;
  jobs: number; prompts: number; answered: number; reused: number; failed: number; notFetched: number; invalid: number;
};
export type RecordedRun = RunSummary & { id: number; inputTokens: number; outputTokens: number; calls: (RunCall & { id: number })[] };

type RunRow = {
  id: number; kind: RunSummary['kind']; scope: string; started_at: string; ended_at: string; jobs_count: number; prompts_count: number;
  answered: number; reused: number; failed: number; not_fetched: number; invalid: number; input_tokens: number; output_tokens: number;
};
type CallRow = {
  id: number; run_id: number; url: string; prompt_id: number; prompt_title: string; evaluated_at: string; duration_ms: number;
  input_tokens: number | null; output_tokens: number | null; outcome: string;
};

export class RunStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) { this.db = db; }

  record(summary: RunSummary, calls: RunCall[]): number {
    const sum = (key: 'inputTokens' | 'outputTokens') => calls.reduce((total, call) => total + (call[key] ?? 0), 0);
    this.db.exec('BEGIN');
    try {
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO runs (kind, scope, started_at, ended_at, jobs_count, prompts_count,
        answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(summary.kind, summary.scope, summary.startedAt, summary.endedAt, summary.jobs, summary.prompts, summary.answered,
          summary.reused, summary.failed, summary.notFetched, summary.invalid, sum('inputTokens'), sum('outputTokens'));
      const insert = this.db.prepare(`INSERT INTO run_calls (run_id, url, prompt_id, prompt_title, evaluated_at, duration_ms,
        input_tokens, output_tokens, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const call of calls) {
        insert.run(lastInsertRowid, call.url, call.promptId, call.promptTitle, call.evaluatedAt, call.durationMs,
          call.inputTokens, call.outputTokens, call.outcome);
      }
      this.db.exec('COMMIT');
      return Number(lastInsertRowid);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  list() {
    const calls = new Map<number, RecordedRun['calls']>();
    for (const row of this.db.prepare('SELECT * FROM run_calls ORDER BY run_id, id').all() as CallRow[]) {
      let list = calls.get(row.run_id);
      if (!list) calls.set(row.run_id, list = []);
      list.push({
        id: row.id, url: row.url, promptId: row.prompt_id, promptTitle: row.prompt_title, evaluatedAt: row.evaluated_at,
        durationMs: row.duration_ms, inputTokens: row.input_tokens, outputTokens: row.output_tokens, outcome: row.outcome,
      });
    }
    const runs = (this.db.prepare('SELECT * FROM runs ORDER BY id DESC').all() as RunRow[]).map((row): RecordedRun => ({
      id: row.id, kind: row.kind, scope: row.scope, startedAt: row.started_at, endedAt: row.ended_at, jobs: row.jobs_count,
      prompts: row.prompts_count, answered: row.answered, reused: row.reused, failed: row.failed, notFetched: row.not_fetched,
      invalid: row.invalid, inputTokens: row.input_tokens, outputTokens: row.output_tokens, calls: calls.get(row.id) ?? [],
    }));
    const allCalls = runs.flatMap(run => run.calls);
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM judgments').get() as { count: number };
    const totals = {
      runs: runs.filter(run => run.kind === 'run').length, previews: runs.filter(run => run.kind === 'preview').length,
      singles: runs.filter(run => run.kind === 'single').length,
      calls: allCalls.length, failedCalls: allCalls.filter(call => call.outcome !== 'Answered').length, judgmentRows: count,
      inputTokens: runs.reduce((total, run) => total + run.inputTokens, 0),
      outputTokens: runs.reduce((total, run) => total + run.outputTokens, 0),
    };
    return { totals, runs };
  }
}
