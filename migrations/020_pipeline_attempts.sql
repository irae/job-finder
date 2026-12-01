ALTER TABLE jobs ADD COLUMN intake_revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE pipeline_attempts (
  url TEXT PRIMARY KEY REFERENCES jobs(url) ON DELETE CASCADE,
  intake_revision INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  required_steps TEXT NOT NULL,
  outcomes TEXT NOT NULL
);
