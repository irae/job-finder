import type { DatabaseSync } from 'node:sqlite';

export type PipelineStepStatus = 'queued' | 'finished' | 'skipped' | 'error' | 'stopped';
export type PipelineMemberOutcome = { promptId: number; status: PipelineStepStatus; reused?: boolean; result?: boolean; reason?: string };
export type PipelineStepOutcome = { status: PipelineStepStatus; result?: boolean; members?: PipelineMemberOutcome[]; reason?: string };
export type PipelineAttemptOutcomes = Record<string, PipelineStepOutcome>;

export function intakeRevision(db: DatabaseSync, url: string) {
  return (db.prepare('SELECT intake_revision FROM jobs WHERE url = ?').get(url) as { intake_revision: number } | undefined)?.intake_revision ?? null;
}

export function startPipelineAttempt(db: DatabaseSync, url: string, revision: number, stepIds: string[], requiredSteps: string[]) {
  const outcomes: PipelineAttemptOutcomes = Object.fromEntries(stepIds.map(id => [id, { status: 'queued' }]));
  const startedAt = new Date().toISOString();
  db.prepare(`INSERT INTO pipeline_progress (url, intake_revision, started_at, required_steps, outcomes) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(url) DO UPDATE SET intake_revision = excluded.intake_revision, started_at = excluded.started_at,
      required_steps = excluded.required_steps, outcomes = excluded.outcomes`)
    .run(url, revision, startedAt, JSON.stringify(requiredSteps), JSON.stringify(outcomes));
  return { outcomes, startedAt };
}

export function updatePipelineAttempt(db: DatabaseSync, url: string, revision: number, outcomes: PipelineAttemptOutcomes,
  terminal = false, completed = false, startedAt?: string, requiredSteps?: string[]) {
  if (!terminal) {
    db.prepare('UPDATE pipeline_progress SET outcomes = ? WHERE url = ? AND intake_revision = ?').run(JSON.stringify(outcomes), url, revision);
    return;
  }
  const stopped = Object.values(outcomes).some(outcome => outcome.status === 'stopped');
  const publishedAt = new Date().toISOString();
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO pipeline_attempts (url, intake_revision, started_at, finished_at, required_steps, outcomes, stopped)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(url) DO UPDATE SET intake_revision = excluded.intake_revision, started_at = excluded.started_at,
        finished_at = excluded.finished_at, required_steps = excluded.required_steps, outcomes = excluded.outcomes,
        stopped = CASE WHEN excluded.stopped = 1 THEN 1 WHEN ? = 1 THEN 0 ELSE pipeline_attempts.stopped END`)
      .run(url, revision, startedAt ?? publishedAt, publishedAt, JSON.stringify(requiredSteps ?? []), JSON.stringify(outcomes), stopped ? 1 : 0, completed ? 1 : 0);
    db.prepare('DELETE FROM pipeline_progress WHERE url = ? AND intake_revision = ?').run(url, revision);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function discardPipelineProgress(db: DatabaseSync, url: string, revision?: number) {
  db.prepare(`DELETE FROM pipeline_progress WHERE url = ?${revision === undefined ? '' : ' AND intake_revision = ?'}`)
    .run(...(revision === undefined ? [url] : [url, revision]));
}

export function pipelineAttemptReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT intake_revision AS intakeRevision, started_at AS startedAt,
    finished_at AS finishedAt, required_steps AS requiredSteps, outcomes, stopped
    FROM pipeline_attempts WHERE url = ?`);
  return (url: string) => {
    const row = query.get(url) as { intakeRevision: number; startedAt: string; finishedAt: string; requiredSteps: string; outcomes: string; stopped: number } | undefined;
    return row ? { ...row, stopped: row.stopped === 1, requiredSteps: JSON.parse(row.requiredSteps) as string[], outcomes: JSON.parse(row.outcomes) as PipelineAttemptOutcomes } : null;
  };
}
