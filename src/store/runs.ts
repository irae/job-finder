import type { DatabaseSync } from 'node:sqlite';
import type { JevErrorKind } from '../judgment/jev.ts';

export type RunCall = {
  url: string; promptId: number; promptTitle: string; evaluatedAt: string; durationMs: number;
  inputTokens: number | null; outputTokens: number | null; outcome: string;
  model?: string | null; inputDigest?: string | null; httpStatus?: number | null; errorKind?: JevErrorKind | null;
  requestBytes?: number | null; retryAfterMs?: number | null;
};
export type RunSummary = {
  kind: 'run' | 'batch' | 'preview' | 'single' | 'pipeline' | 'refresh'; scope: string; startedAt: string; endedAt: string;
  jobs: number; prompts: number; answered: number; reused: number; failed: number; unchecked: number; invalid: number;
  promptId?: number; promptTitle?: string; model?: string;
};
type RunStatus = 'running' | 'stopped' | 'completed' | 'abandoned';
export type StopReason = 'completed' | 'user_stopped' | 'server_restarted' | 'consecutive_errors' | 'internal_error' | 'rate_limited' | 'pipeline_disabled' | 'abandoned';
export type RunJobStatus = 'pending' | 'finished' | 'stopped' | 'error' | 'deferred' | 'superseded';
export type StoredRun = Omit<RunSummary, 'endedAt' | 'promptId' | 'promptTitle' | 'model'> & {
  id: number; endedAt: string | null; status: RunStatus; stopReason: StopReason | null; sessionsCount: number; elapsedMs: number;
  promptId: number | null; promptTitle: string | null; promptDigest: string | null; promptSnapshot: string | null;
  profilePath: string | null; model: string | null; inputTokens: number; outputTokens: number;
  pipelineDigest: string | null; workers: number | null;
  jobsFinished: number; jobsStopped: number; jobsError: number; jobsDeferred: number; jobsSuperseded: number;
  label: 'Pipeline Run' | 'Prompt Run' | 'JEV batch' | 'Refresh Run' | null;
};
export type RefreshCheckCounts = { closed: number; inconclusive: number; closedReasons: Record<string, number>; inconclusiveReasons: Record<string, number> };
export type RecordedRun = StoredRun & { calls: (RunCall & { id: number; sessionId: number | null })[]; refresh?: RefreshCheckCounts };
export type RunSelection = 'not-judged' | 'stale' | 'all';
export type RunStart = {
  promptId: number; promptTitle: string; promptDigest: string; promptSnapshot: string; model: string;
  selection: RunSelection; startedAt: string; jobs: number; unchecked: number; invalid: number;
};
export type RunEvent = {
  at: string; level: 'info' | 'warn' | 'error'; kind: 'start' | 'resume' | 'ok' | 'err' | 'wait' | 'reuse' | 'skip' | 'prog' | 'stop' | 'done';
  message: string; url?: string; meta?: Record<string, unknown>;
};

type RunRow = {
  id: number; kind: RunSummary['kind']; scope: string; started_at: string; ended_at: string | null; jobs_count: number; prompts_count: number;
  answered: number; reused: number; failed: number; not_fetched: number; invalid: number; input_tokens: number; output_tokens: number;
  status: RunStatus; stop_reason: StopReason | null; sessions_count: number; elapsed_ms: number;
  prompt_id: number | null; prompt_title: string | null; prompt_digest: string | null; prompt_snapshot: string | null;
  profile_path: string | null; model: string | null; pipeline_digest: string | null; workers: number | null;
  jobs_finished: number; jobs_stopped: number; jobs_error: number; jobs_deferred: number; jobs_superseded: number;
};
type CallRow = {
  id: number; run_id: number; url: string; prompt_id: number; prompt_title: string; evaluated_at: string; duration_ms: number;
  input_tokens: number | null; output_tokens: number | null; outcome: string;
  session_id: number | null; model: string | null; input_digest: string | null; http_status: number | null;
  error_kind: JevErrorKind | null; request_bytes: number | null; retry_after_ms: number | null;
};

type Session = { id: number; run_id: number; started_at: string };

function readRun(row: RunRow): StoredRun {
  return {
    id: row.id, kind: row.kind, scope: row.scope, startedAt: row.started_at, endedAt: row.ended_at, jobs: row.jobs_count,
    prompts: row.prompts_count, answered: row.answered, reused: row.reused, failed: row.failed, unchecked: row.not_fetched,
    invalid: row.invalid, inputTokens: row.input_tokens, outputTokens: row.output_tokens, status: row.status,
    stopReason: row.stop_reason, sessionsCount: row.sessions_count, elapsedMs: row.elapsed_ms, promptId: row.prompt_id,
    promptTitle: row.prompt_title, promptDigest: row.prompt_digest, promptSnapshot: row.prompt_snapshot, profilePath: row.profile_path,
    model: row.model, pipelineDigest: row.pipeline_digest, workers: row.workers,
    jobsFinished: row.jobs_finished, jobsStopped: row.jobs_stopped, jobsError: row.jobs_error,
    jobsDeferred: row.jobs_deferred, jobsSuperseded: row.jobs_superseded,
    label: row.kind === 'pipeline' ? 'Pipeline Run' : row.kind === 'refresh' ? 'Refresh Run'
      : row.kind === 'run' ? 'Prompt Run' : row.kind === 'batch' ? 'JEV batch' : null,
  };
}

function duration(start: string, end: string) { return Math.max(0, Date.parse(end) - Date.parse(start)) || 0; }

export class RunStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync, restartedAt = new Date().toISOString()) {
    this.db = db;
    this.recover(restartedAt);
  }

  findUnfinished(promptId: number, promptDigest: string): StoredRun | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE kind = 'run' AND status = 'stopped'
      AND prompt_id = ? AND prompt_digest = ? ORDER BY id DESC LIMIT 1`).get(promptId, promptDigest) as RunRow | undefined;
    return row && row.answered + row.reused + row.failed < row.jobs_count ? readRun(row) : null;
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private assertNoActiveRun() {
    const active = this.db.prepare(`SELECT 1 FROM runs WHERE status = 'running' AND kind IN ('run', 'pipeline', 'refresh')`).get();
    if (active) throw new Error('A Run is already active');
  }

  private insertJobs(runId: number, jobs: { url: string }[]) {
    const insert = this.db.prepare(`INSERT INTO run_jobs (run_id, url, position, status) VALUES (?, ?, ?, 'pending')`);
    jobs.forEach((job, position) => insert.run(runId, job.url, position));
  }

  private recover(at: string) {
    this.transaction(() => {
      const running = this.db.prepare("SELECT id FROM runs WHERE kind IN ('run', 'pipeline', 'refresh') AND status = 'running'").all() as { id: number }[];
      for (const { id } of running) {
        const sessions = this.db.prepare('SELECT id, run_id, started_at FROM run_sessions WHERE run_id = ? AND ended_at IS NULL')
          .all(id) as Session[];
        let elapsed = 0;
        for (const session of sessions) {
          const { last } = this.db.prepare(`SELECT max(at) AS last FROM (
            SELECT max(at) AS at FROM run_events WHERE run_id = ? AND session_id = ?
            UNION ALL SELECT max(evaluated_at) FROM run_calls WHERE run_id = ? AND session_id = ?)`)
            .get(id, session.id, id, session.id) as { last: string | null };
          elapsed += this.closeSession(session, at, 'server_restarted', last ?? session.started_at);
        }
        this.closeRun(id, at, 'server_restarted', elapsed);
        this.recordEvent(id, sessions.at(-1)?.id ?? null, { at, level: 'warn', kind: 'stop', message: 'Server restarted.' });
      }
    });
  }

  private closeRun(id: number, at: string, reason: StopReason, elapsed: number) {
    this.db.prepare(`UPDATE runs SET status = ?, ended_at = ?, stop_reason = ?, elapsed_ms = elapsed_ms + ? WHERE id = ?`)
      .run(reason === 'completed' ? 'completed' : 'stopped', at, reason, elapsed, id);
  }

  private closeSession(session: Session, at: string, reason: StopReason, lastActiveAt = at) {
    const elapsed = duration(session.started_at, lastActiveAt);
    this.db.prepare('UPDATE run_sessions SET ended_at = ?, stop_reason = ?, duration_ms = ? WHERE id = ?')
      .run(at, reason, elapsed, session.id);
    return elapsed;
  }

  recordEvent(runId: number, sessionId: number | null, event: RunEvent) {
    const { lastInsertRowid } = this.db.prepare(`INSERT INTO run_events (run_id, session_id, at, level, kind, url, message, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(runId, sessionId, event.at, event.level, event.kind, event.url ?? null,
        event.message, event.meta === undefined ? null : JSON.stringify(event.meta));
    return Number(lastInsertRowid);
  }

  startSession(start: RunStart) {
    return this.transaction(() => {
      const previous = this.findUnfinished(start.promptId, start.promptDigest);
      const sessionNumber = (previous?.sessionsCount ?? 0) + 1;
      let runId: number;
      if (previous) {
        runId = previous.id;
        this.db.prepare(`UPDATE runs SET scope = ?, jobs_count = ?, status = 'running', ended_at = NULL, stop_reason = NULL,
          sessions_count = ?, not_fetched = not_fetched + ?, invalid = invalid + ? WHERE id = ?`)
          .run(start.selection, start.jobs, sessionNumber, start.unchecked, start.invalid, runId);
      } else {
        const { lastInsertRowid } = this.db.prepare(`INSERT INTO runs (kind, scope, status, prompt_id, prompt_title, prompt_digest,
          prompt_snapshot, model, started_at, jobs_count, prompts_count, answered, reused, failed,
          not_fetched, invalid, input_tokens, output_tokens)
          VALUES ('run', ?, 'running', ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, 0, ?, ?, 0, 0)`)
          .run(start.selection, start.promptId, start.promptTitle, start.promptDigest, start.promptSnapshot,
            start.model, start.startedAt, start.jobs, start.unchecked, start.invalid);
        runId = Number(lastInsertRowid);
      }
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO run_sessions (run_id, session_number, selection, started_at,
        not_fetched, invalid, prompt_snapshot) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(runId, sessionNumber, start.selection, start.startedAt, start.unchecked, start.invalid, start.promptSnapshot);
      const sessionId = Number(lastInsertRowid);
      const event: RunEvent = { at: start.startedAt, level: 'info', kind: previous ? 'resume' : 'start',
        message: `${previous ? 'Resumed' : 'Started'} ${start.promptTitle}` };
      this.recordEvent(runId, sessionId, event);
      return { runId, sessionId, sessionNumber, resumed: previous !== null, event };
    });
  }

  processedUrls(runId: number): string[] {
    return (this.db.prepare(`SELECT url FROM run_calls WHERE run_id = ? AND (http_status IS NULL OR http_status != 429)
      UNION SELECT url FROM run_events WHERE run_id = ? AND kind = 'reuse' AND url IS NOT NULL`)
      .all(runId, runId) as { url: string }[]).map(row => row.url);
  }

  private openSession(sessionId: number): Session {
    const session = this.db.prepare(`SELECT s.id, s.run_id, s.started_at FROM run_sessions s JOIN runs r ON r.id = s.run_id
      WHERE s.id = ? AND s.ended_at IS NULL AND r.status = 'running'`).get(sessionId) as Session | undefined;
    if (!session) throw new Error(`Run session ${sessionId} is not open.`);
    return session;
  }

  private insertCall(runId: number, sessionId: number | null, call: RunCall) {
    this.db.prepare(`INSERT INTO run_calls (run_id, session_id, url, prompt_id, prompt_title, evaluated_at, duration_ms,
      input_tokens, output_tokens, outcome, model, input_digest, http_status, error_kind, request_bytes, retry_after_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(runId, sessionId, call.url, call.promptId, call.promptTitle,
        call.evaluatedAt, call.durationMs, call.inputTokens, call.outputTokens, call.outcome, call.model ?? null,
        call.inputDigest ?? null, call.httpStatus ?? null, call.errorKind ?? null, call.requestBytes ?? null, call.retryAfterMs ?? null);
  }

  private count(session: Session, delta: { answered: number; reused: number; failed: number; inputTokens: number; outputTokens: number }) {
    for (const [table, id] of [['runs', session.run_id], ['run_sessions', session.id]] as const) {
      this.db.prepare(`UPDATE ${table} SET answered = answered + $answered, reused = reused + $reused, failed = failed + $failed,
        input_tokens = input_tokens + $inputTokens, output_tokens = output_tokens + $outputTokens WHERE id = $id`)
        .run({ ...delta, id });
    }
  }

  commitCall(sessionId: number, call: RunCall, event: RunEvent, saveAnswer?: () => void) {
    return this.transaction(() => {
      const session = this.openSession(sessionId);
      saveAnswer?.();
      this.insertCall(session.run_id, sessionId, call);
      this.recordEvent(session.run_id, sessionId, event);
      const answered = call.outcome === 'Answered' ? 1 : 0;
      const delta = { answered, reused: 0, failed: !answered && call.httpStatus !== 429 ? 1 : 0,
        inputTokens: call.inputTokens ?? 0, outputTokens: call.outputTokens ?? 0 };
      this.count(session, delta);
      return delta;
    });
  }

  recordReuse(sessionId: number, url: string, at: string) {
    return this.transaction(() => {
      const session = this.openSession(sessionId);
      const event: RunEvent = { at, level: 'info', kind: 'reuse', url, message: 'Reused Judgment.' };
      this.recordEvent(session.run_id, sessionId, event);
      this.count(session, { answered: 0, reused: 1, failed: 0, inputTokens: 0, outputTokens: 0 });
      return event;
    });
  }

  skipJob(sessionId: number, url: string, at: string, message: string) {
    return this.transaction(() => {
      const session = this.openSession(sessionId);
      this.db.prepare('UPDATE runs SET jobs_count = jobs_count - 1 WHERE id = ?').run(session.run_id);
      const event: RunEvent = { at, level: 'warn', kind: 'skip', url, message };
      this.recordEvent(session.run_id, sessionId, event);
      return event;
    });
  }

  finishSession(sessionId: number, at: string, reason: StopReason, message: string = reason) {
    return this.transaction(() => {
      const session = this.openSession(sessionId);
      const elapsed = this.closeSession(session, at, reason);
      this.closeRun(session.run_id, at, reason, elapsed);
      const event: RunEvent = { at, level: 'info', kind: reason === 'completed' ? 'done' : 'stop', message };
      this.recordEvent(session.run_id, sessionId, event);
      return event;
    });
  }

  findResumablePipeline(digest: string, selection: string): StoredRun | null {
    const row = this.db.prepare(`SELECT * FROM runs WHERE kind = 'pipeline' AND status = 'stopped'
      AND pipeline_digest = ? AND scope = ?
      AND EXISTS (SELECT 1 FROM run_jobs WHERE run_id = runs.id AND status = 'pending')
      ORDER BY id DESC LIMIT 1`).get(digest, selection) as RunRow | undefined;
    return row ? readRun(row) : null;
  }

  beginPipelineRun(start: {
    digest: string; selection: string; snapshot: string; workers: number; prompts: number; startedAt: string; jobs: { url: string }[];
  }) {
    return this.transaction(() => {
      this.assertNoActiveRun();
      const previous = this.findResumablePipeline(start.digest, start.selection);
      this.db.prepare(`UPDATE runs SET status = 'abandoned', ended_at = ?, stop_reason = 'abandoned'
        WHERE kind = 'pipeline' AND status = 'stopped' AND id != ?`).run(start.startedAt, previous?.id ?? 0);
      let runId: number;
      let sessionNumber: number;
      if (previous) {
        runId = previous.id;
        sessionNumber = previous.sessionsCount + 1;
        this.db.prepare(`UPDATE runs SET status = 'running', ended_at = NULL, stop_reason = NULL, sessions_count = ?,
          workers = ?, pipeline_snapshot = ? WHERE id = ?`).run(sessionNumber, start.workers, start.snapshot, runId);
      } else {
        const inserted = this.db.prepare(`INSERT INTO runs (kind, scope, status, started_at, jobs_count, prompts_count,
          answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens, sessions_count,
          pipeline_digest, pipeline_snapshot, workers)
          VALUES ('pipeline', ?, 'running', ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 1, ?, ?, ?)`)
          .run(start.selection, start.startedAt, start.jobs.length, start.prompts, start.digest, start.snapshot, start.workers);
        runId = Number(inserted.lastInsertRowid);
        sessionNumber = 1;
        this.insertJobs(runId, start.jobs);
      }
      const session = this.db.prepare(`INSERT INTO run_sessions (run_id, session_number, selection, started_at,
        pipeline_digest, pipeline_snapshot, workers) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(runId, sessionNumber, start.selection, start.startedAt, start.digest, start.snapshot, start.workers);
      const sessionId = Number(session.lastInsertRowid);
      const event: RunEvent = {
        at: start.startedAt, level: 'info', kind: previous ? 'resume' : 'start',
        message: `${previous ? 'Resumed' : 'Started'} Pipeline Run`,
      };
      this.recordEvent(runId, sessionId, event);
      const stored = readRun(this.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow);
      return { runId, sessionId, sessionNumber, resumed: previous !== null, event, run: stored };
    });
  }

  beginRefreshRun(start: {
    scope: string; workers: number; skipCheckedWithinDays: number; skippedFinal: number; startedAt: string; jobs: { url: string }[];
  }) {
    return this.transaction(() => {
      this.assertNoActiveRun();
      const inserted = this.db.prepare(`INSERT INTO runs (kind, scope, status, started_at, jobs_count, prompts_count,
        answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens, sessions_count, workers)
        VALUES ('refresh', ?, 'running', ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, 1, ?)`)
        .run(start.scope, start.startedAt, start.jobs.length, start.workers);
      const runId = Number(inserted.lastInsertRowid);
      this.insertJobs(runId, start.jobs);
      const session = this.db.prepare(`INSERT INTO run_sessions (run_id, session_number, selection, started_at, workers) VALUES (?, 1, ?, ?, ?)`)
        .run(runId, start.scope, start.startedAt, start.workers);
      const sessionId = Number(session.lastInsertRowid);
      const event: RunEvent = { at: start.startedAt, level: 'info', kind: 'start', message: 'Started Refresh Run',
        meta: { skipCheckedWithinDays: start.skipCheckedWithinDays, skippedFinal: start.skippedFinal } };
      this.recordEvent(runId, sessionId, event);
      return { runId, sessionId, event };
    });
  }

  pendingPipelineJobs(runId: number) {
    return this.db.prepare(`SELECT run_jobs.url, run_jobs.position, jobs.title AS title, jobs.company AS company
      FROM run_jobs LEFT JOIN jobs ON jobs.url = run_jobs.url
      WHERE run_jobs.run_id = ? AND run_jobs.status = 'pending' ORDER BY run_jobs.position`)
      .all(runId) as { url: string; position: number; title: string | null; company: string | null }[];
  }

  completeJob(sessionId: number, url: string, status: Exclude<RunJobStatus, 'pending'>, at: string, reason?: string, event?: RunEvent) {
    const column = { finished: 'jobs_finished', stopped: 'jobs_stopped', error: 'jobs_error', deferred: 'jobs_deferred', superseded: 'jobs_superseded' }[status];
    return this.transaction(() => {
      const session = this.openSession(sessionId);
      const updated = this.db.prepare(`UPDATE run_jobs SET status = ?, finished_at = ?, reason = ?
        WHERE run_id = ? AND url = ? AND status = 'pending'`).run(status, at, reason ?? null, session.run_id, url);
      if (!updated.changes) return false;
      if (event) this.recordEvent(session.run_id, sessionId, event);
      for (const [table, id] of [['runs', session.run_id], ['run_sessions', session.id]] as const) {
        this.db.prepare(`UPDATE ${table} SET ${column} = ${column} + 1 WHERE id = ?`).run(id);
      }
      return true;
    });
  }

  record(summary: RunSummary, calls: RunCall[]): number {
    const sum = (key: 'inputTokens' | 'outputTokens') => calls.reduce((total, call) => total + (call[key] ?? 0), 0);
    return this.transaction(() => {
      const { lastInsertRowid } = this.db.prepare(`INSERT INTO runs (kind, scope, started_at, ended_at, jobs_count, prompts_count,
        answered, reused, failed, not_fetched, invalid, input_tokens, output_tokens, stop_reason, elapsed_ms, prompt_id, prompt_title, model)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?)`)
        .run(summary.kind, summary.scope, summary.startedAt, summary.endedAt, summary.jobs, summary.prompts, summary.answered,
          summary.reused, summary.failed, summary.unchecked, summary.invalid, sum('inputTokens'), sum('outputTokens'),
          duration(summary.startedAt, summary.endedAt), summary.promptId ?? null, summary.promptTitle ?? null, summary.model ?? null);
      const runId = Number(lastInsertRowid);
      for (const call of calls) this.insertCall(runId, null, call);
      return runId;
    });
  }

  private refreshCheckCounts() {
    const counts = new Map<number, RefreshCheckCounts>();
    const rows = this.db.prepare(`SELECT runs.id, json_extract(run_events.meta_json, '$.outcome') AS outcome, run_jobs.reason, count(*) AS n
      FROM runs JOIN run_events ON run_events.run_id = runs.id JOIN run_jobs ON run_jobs.run_id = runs.id AND run_jobs.url = run_events.url
      WHERE runs.kind = 'refresh' AND run_events.kind = 'prog' AND outcome IN ('closed', 'inconclusive')
      GROUP BY runs.id, outcome, run_jobs.reason`).all() as { id: number; outcome: 'closed' | 'inconclusive'; reason: string | null; n: number }[];
    for (const { id, outcome, reason, n } of rows) {
      const run = counts.get(id) ?? { closed: 0, inconclusive: 0, closedReasons: {}, inconclusiveReasons: {} };
      counts.set(id, run);
      run[outcome] += n;
      if (reason) run[`${outcome}Reasons`][reason] = n;
    }
    return counts;
  }

  list() {
    const calls = new Map<number, RecordedRun['calls']>();
    for (const row of this.db.prepare('SELECT * FROM run_calls ORDER BY run_id, id').all() as CallRow[]) {
      let list = calls.get(row.run_id);
      if (!list) calls.set(row.run_id, list = []);
      list.push({
        id: row.id, url: row.url, promptId: row.prompt_id, promptTitle: row.prompt_title, evaluatedAt: row.evaluated_at,
        durationMs: row.duration_ms, inputTokens: row.input_tokens, outputTokens: row.output_tokens, outcome: row.outcome,
        sessionId: row.session_id, model: row.model, inputDigest: row.input_digest, httpStatus: row.http_status,
        errorKind: row.error_kind, requestBytes: row.request_bytes, retryAfterMs: row.retry_after_ms,
      });
    }
    const checks = this.refreshCheckCounts();
    const runs = (this.db.prepare('SELECT * FROM runs ORDER BY id DESC').all() as RunRow[]).map((row): RecordedRun => ({
      ...readRun(row), kind: row.kind === 'batch' ? 'run' : row.kind, calls: calls.get(row.id) ?? [],
      ...(row.kind === 'refresh' ? { refresh: checks.get(row.id) ?? { closed: 0, inconclusive: 0, closedReasons: {}, inconclusiveReasons: {} } } : {}),
    }));
    const allCalls = runs.flatMap(run => run.calls);
    const { count } = this.db.prepare('SELECT COUNT(*) AS count FROM judgments').get() as { count: number };
    const totals = {
      runs: runs.filter(run => run.kind === 'run' || run.kind === 'pipeline' || run.kind === 'refresh').length, previews: runs.filter(run => run.kind === 'preview').length,
      singles: runs.filter(run => run.kind === 'single').length,
      calls: allCalls.length, failedCalls: allCalls.filter(call => call.outcome !== 'Answered' && call.httpStatus !== 429).length, judgmentRows: count,
      inputTokens: runs.reduce((total, run) => total + run.inputTokens, 0),
      outputTokens: runs.reduce((total, run) => total + run.outputTokens, 0),
    };
    return { totals, runs };
  }
}
