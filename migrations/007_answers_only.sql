DROP INDEX judgments_inbox;
ALTER TABLE judgments DROP COLUMN in_inbox;
DELETE FROM judgments WHERE json_extract(outcome, '$.status') IS NOT 'Answered';
