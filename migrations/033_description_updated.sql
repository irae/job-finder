ALTER TABLE jobs ADD COLUMN description_updated_at TEXT;

UPDATE jobs SET description_updated_at = last_checked_at WHERE last_check_outcome = 'updated';
