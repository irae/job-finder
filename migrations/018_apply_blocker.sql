ALTER TABLE jobs ADD COLUMN apply_blocker TEXT
  CHECK (apply_blocker IS NULL OR apply_blocker IN ('job-not-found', 'job-unavailable', 'candidate-ineligible', 'other'));
ALTER TABLE jobs ADD COLUMN apply_blocker_reason TEXT;
ALTER TABLE jobs ADD COLUMN apply_blocker_at TEXT;
