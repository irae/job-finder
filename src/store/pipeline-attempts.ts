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
  db.prepare(`INSERT INTO pipeline_attempts (url, intake_revision, started_at, finished_at, required_steps, outcomes) VALUES (?, ?, ?, NULL, ?, ?)
    ON CONFLICT(url) DO UPDATE SET intake_revision = excluded.intake_revision, started_at = excluded.started_at,
      finished_at = NULL, required_steps = excluded.required_steps, outcomes = excluded.outcomes`).run(url, revision, startedAt, JSON.stringify(requiredSteps), JSON.stringify(outcomes));
  return outcomes;
}

export function updatePipelineAttempt(db: DatabaseSync, url: string, revision: number, outcomes: PipelineAttemptOutcomes, terminal = false) {
  db.prepare(`UPDATE pipeline_attempts SET outcomes = ?, finished_at = ? WHERE url = ? AND intake_revision = ?`)
    .run(JSON.stringify(outcomes), terminal ? new Date().toISOString() : null, url, revision);
}

export function pipelineAttemptReader(db: DatabaseSync) {
  const query = db.prepare(`SELECT attempts.intake_revision AS intakeRevision, attempts.started_at AS startedAt,
    attempts.finished_at AS finishedAt, attempts.required_steps AS requiredSteps, attempts.outcomes
    FROM pipeline_attempts attempts JOIN jobs ON jobs.url = attempts.url AND jobs.intake_revision = attempts.intake_revision
    WHERE attempts.url = ?`);
  return (url: string) => {
    const row = query.get(url) as { intakeRevision: number; startedAt: string; finishedAt: string | null; requiredSteps: string; outcomes: string } | undefined;
    return row ? { ...row, requiredSteps: JSON.parse(row.requiredSteps) as string[], outcomes: JSON.parse(row.outcomes) as PipelineAttemptOutcomes } : null;
  };
}
