ALTER TABLE jobs ADD COLUMN inconclusive_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN inconclusive_since TEXT;
ALTER TABLE jobs ADD COLUMN closed_since TEXT;
ALTER TABLE jobs ADD COLUMN closed_final INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN last_conclusive_check_at TEXT;

UPDATE jobs SET closed_since = closed_at WHERE closed = 1 AND closed_fetches > 0;
UPDATE jobs SET inconclusive_count = 1, inconclusive_since = last_checked_at
  WHERE last_check_outcome LIKE 'inconclusive:%'
    AND last_check_outcome NOT IN ('inconclusive:bot-wall', 'inconclusive:http-202-challenge', 'inconclusive:description-check-error');
UPDATE jobs SET last_conclusive_check_at = last_checked_at
  WHERE last_check_outcome NOT LIKE 'inconclusive%' AND last_check_outcome NOT LIKE 'deferred%';

ALTER TABLE jobs DROP COLUMN closed_fetches;
