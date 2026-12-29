ALTER TABLE jobs ADD COLUMN closed INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN closed_reason TEXT;
ALTER TABLE jobs ADD COLUMN closed_at TEXT;
ALTER TABLE jobs ADD COLUMN closed_fetches INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN closed_auto_archived INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN last_checked_at TEXT;
ALTER TABLE jobs ADD COLUMN last_check_outcome TEXT;

ALTER TABLE jobs ADD COLUMN next_apply_blocker TEXT
  CHECK (next_apply_blocker IS NULL OR next_apply_blocker IN ('job-not-found', 'job-unavailable', 'job-closed', 'candidate-ineligible', 'other'));
UPDATE jobs SET next_apply_blocker = apply_blocker;
ALTER TABLE jobs DROP COLUMN apply_blocker;
ALTER TABLE jobs RENAME COLUMN next_apply_blocker TO apply_blocker;

UPDATE jobs SET closed = 1, closed_reason = 'agent:' || apply_blocker, closed_at = apply_blocker_at
  WHERE apply_blocker IN ('job-not-found', 'job-unavailable');
UPDATE jobs SET archived = 1, closed_auto_archived = 1
  WHERE closed = 1 AND archived = 0 AND starred = 0 AND applied IS NULL;
