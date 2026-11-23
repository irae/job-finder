ALTER TABLE run_sessions ADD COLUMN prompt_snapshot TEXT;
ALTER TABLE run_sessions ADD COLUMN profile_path TEXT;

UPDATE run_sessions
SET (prompt_snapshot, profile_path) = (
  SELECT prompt_snapshot, profile_path FROM runs WHERE runs.id = run_sessions.run_id
)
WHERE session_number = 1;
