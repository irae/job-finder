CREATE TABLE run_jobs (
  run_id INTEGER NOT NULL REFERENCES runs(id),
  url TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'finished', 'stopped', 'error', 'deferred', 'superseded')),
  finished_at TEXT,
  reason TEXT,
  PRIMARY KEY (run_id, url)
);
CREATE INDEX run_jobs_run_status_position ON run_jobs (run_id, status, position);

ALTER TABLE runs ADD COLUMN pipeline_digest TEXT;
ALTER TABLE runs ADD COLUMN pipeline_snapshot TEXT;
ALTER TABLE runs ADD COLUMN workers INTEGER;
ALTER TABLE runs ADD COLUMN jobs_finished INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN jobs_stopped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN jobs_error INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN jobs_deferred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN jobs_superseded INTEGER NOT NULL DEFAULT 0;

ALTER TABLE run_sessions ADD COLUMN pipeline_digest TEXT;
ALTER TABLE run_sessions ADD COLUMN pipeline_snapshot TEXT;
ALTER TABLE run_sessions ADD COLUMN workers INTEGER;
ALTER TABLE run_sessions ADD COLUMN jobs_finished INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_sessions ADD COLUMN jobs_stopped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_sessions ADD COLUMN jobs_error INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_sessions ADD COLUMN jobs_deferred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE run_sessions ADD COLUMN jobs_superseded INTEGER NOT NULL DEFAULT 0;

ALTER TABLE run_calls ADD COLUMN retry_after_ms INTEGER;

CREATE TABLE jev_failures (
  url TEXT NOT NULL,
  prompt_id INTEGER NOT NULL,
  input_digest TEXT NOT NULL,
  failed_at TEXT NOT NULL,
  error_kind TEXT NOT NULL,
  http_status INTEGER,
  reason TEXT NOT NULL,
  PRIMARY KEY (url, prompt_id, input_digest)
);

ALTER TABLE jobs DROP COLUMN intake_check_migrated;
ALTER TABLE jobs DROP COLUMN page_check_migrated;
