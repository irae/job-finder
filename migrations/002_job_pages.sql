CREATE TABLE job_pages (
  url TEXT PRIMARY KEY REFERENCES jobs(url),
  via TEXT NOT NULL,
  status INTEGER NOT NULL,
  final_url TEXT NOT NULL,
  content_type TEXT,
  body BLOB NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE job_page_deferrals (
  url TEXT PRIMARY KEY REFERENCES jobs(url),
  status INTEGER NOT NULL,
  refresh_after TEXT NOT NULL,
  deferred_at TEXT NOT NULL
);
