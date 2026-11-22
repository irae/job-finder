CREATE TABLE runs (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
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
  outcome TEXT NOT NULL
);

CREATE INDEX run_calls_run ON run_calls (run_id, id);
