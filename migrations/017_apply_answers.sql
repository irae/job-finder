CREATE TABLE apply_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_url TEXT NOT NULL,
  host TEXT,
  company TEXT,
  title TEXT,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  field TEXT,
  captured_at TEXT NOT NULL
);

CREATE INDEX apply_answers_captured_at_id_idx ON apply_answers (captured_at DESC, id DESC);
CREATE INDEX apply_answers_job_url_idx ON apply_answers (job_url);
