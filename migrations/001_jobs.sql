CREATE TABLE jobs (
  url TEXT PRIMARY KEY,
  title TEXT,
  company TEXT,
  data TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  fetch_required INTEGER NOT NULL DEFAULT 1,
  judgment_required INTEGER NOT NULL DEFAULT 1
);
