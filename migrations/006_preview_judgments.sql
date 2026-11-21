CREATE TABLE judgment_history (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL,
  prompt_id INTEGER NOT NULL,
  definition TEXT NOT NULL,
  input_digest TEXT,
  outcome TEXT NOT NULL,
  evaluated_at TEXT NOT NULL,
  in_inbox INTEGER NOT NULL DEFAULT 0 CHECK (in_inbox IN (0, 1)),
  input_tokens INTEGER,
  output_tokens INTEGER
);

INSERT INTO judgment_history (id, url, prompt_id, definition, input_digest, outcome, evaluated_at, in_inbox)
SELECT id, url, prompt_id, definition, input_digest, outcome, evaluated_at, 1 FROM judgments;

DROP TABLE judgments;
ALTER TABLE judgment_history RENAME TO judgments;

CREATE INDEX judgments_inbox ON judgments (url, prompt_id, id DESC) WHERE in_inbox = 1;
CREATE INDEX judgments_answered ON judgments (url, prompt_id, input_digest, id DESC)
WHERE json_extract(outcome, '$.status') = 'Answered';
