DELETE FROM pipeline_attempts WHERE finished_at IS NULL;

CREATE TABLE pipeline_progress (
  url TEXT PRIMARY KEY REFERENCES jobs(url) ON DELETE CASCADE,
  intake_revision INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  required_steps TEXT NOT NULL,
  outcomes TEXT NOT NULL
);
