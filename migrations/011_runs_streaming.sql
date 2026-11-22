ALTER TABLE run_calls RENAME TO run_calls_010;
ALTER TABLE runs RENAME TO runs_010;

CREATE TABLE runs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  stop_reason TEXT,
  prompt_id INTEGER,
  prompt_title TEXT,
  prompt_digest TEXT,
  prompt_snapshot TEXT,
  profile_path TEXT,
  model TEXT,
  sessions_count INTEGER NOT NULL DEFAULT 1,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  elapsed_ms INTEGER NOT NULL DEFAULT 0,
  jobs_count INTEGER NOT NULL,
  prompts_count INTEGER NOT NULL,
  answered INTEGER NOT NULL,
  reused INTEGER NOT NULL,
  failed INTEGER NOT NULL,
  not_fetched INTEGER NOT NULL,
  invalid INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL
);
INSERT INTO runs (id, kind, scope, started_at, ended_at, jobs_count, prompts_count, answered, reused, failed,
  not_fetched, invalid, input_tokens, output_tokens, stop_reason, elapsed_ms)
SELECT id, kind, scope, started_at, ended_at, jobs_count, prompts_count, answered, reused, failed,
  not_fetched, invalid, input_tokens, output_tokens, 'completed',
  max(0, coalesce(round((unixepoch(ended_at, 'subsec') - unixepoch(started_at, 'subsec')) * 1000), 0))
FROM runs_010;
CREATE INDEX runs_unfinished_unique_prompt ON runs (kind, status, prompt_id, prompt_digest, id DESC);

CREATE TABLE run_sessions (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  session_number INTEGER NOT NULL,
  selection TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  stop_reason TEXT,
  answered INTEGER NOT NULL DEFAULT 0,
  reused INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  not_fetched INTEGER NOT NULL DEFAULT 0,
  invalid INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX run_sessions_run ON run_sessions (run_id, session_number);

CREATE TABLE run_calls (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  url TEXT NOT NULL,
  prompt_id INTEGER NOT NULL,
  prompt_title TEXT NOT NULL,
  evaluated_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  outcome TEXT NOT NULL,
  session_id INTEGER REFERENCES run_sessions(id),
  model TEXT,
  input_digest TEXT,
  http_status INTEGER,
  error_kind TEXT,
  request_bytes INTEGER
);
INSERT INTO run_calls (id, run_id, url, prompt_id, prompt_title, evaluated_at, duration_ms, input_tokens, output_tokens, outcome)
SELECT id, run_id, url, prompt_id, prompt_title, evaluated_at, duration_ms, input_tokens, output_tokens, outcome FROM run_calls_010;
DROP TABLE run_calls_010;
DROP TABLE runs_010;
CREATE INDEX run_calls_run ON run_calls (run_id, id);
CREATE INDEX run_calls_run_url ON run_calls (run_id, url);

CREATE TABLE run_events (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs(id),
  session_id INTEGER REFERENCES run_sessions(id),
  at TEXT NOT NULL,
  level TEXT NOT NULL,
  kind TEXT NOT NULL,
  url TEXT,
  message TEXT NOT NULL,
  meta_json TEXT
);
CREATE INDEX run_events_run ON run_events (run_id, id);
