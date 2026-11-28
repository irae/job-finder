CREATE TABLE candidate_documents (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('profile', 'preferences')),
  title TEXT NOT NULL,
  markdown TEXT NOT NULL,
  created_at TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  archived_at TEXT
);
CREATE UNIQUE INDEX candidate_documents_title ON candidate_documents (kind, lower(title));
DELETE FROM system_settings WHERE key IN ('selectedProfile', 'selectedPreferences');
