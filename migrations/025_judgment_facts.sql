CREATE TABLE judgment_facts (
  url TEXT NOT NULL,
  prompt_id INTEGER NOT NULL,
  judgment_id INTEGER NOT NULL UNIQUE,
  input_digest TEXT NOT NULL,
  unique_prompt_digest TEXT,
  description_digest TEXT,
  job_metadata_digest TEXT,
  outlet_digest TEXT,
  evaluated_at TEXT NOT NULL,
  noul_probabilities TEXT,
  normalized_ratings TEXT,
  PRIMARY KEY (url, prompt_id)
);
