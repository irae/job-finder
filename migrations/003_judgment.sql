CREATE TABLE prompts (
  id INTEGER PRIMARY KEY,
  definition TEXT NOT NULL
);

CREATE TABLE judgments (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL REFERENCES jobs(url),
  prompt_id INTEGER NOT NULL REFERENCES prompts(id),
  definition TEXT NOT NULL,
  input_digest TEXT,
  outcome TEXT NOT NULL,
  evaluated_at TEXT NOT NULL
);

CREATE INDEX judgments_latest ON judgments (url, prompt_id, id DESC);
