import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_PIPELINE_YAML } from '../src/pipeline/definition.ts';
import { refreshEvidenceDigests } from '../src/store/description.ts';

const previousDefault = `steps:
  intake-check:
    type: description-check
    source: intake
    input: prompt

  fetch-page:
    type: fetch-page
    requires:
      - step: intake-check
        result: false

  page-check:
    type: description-check
    source: job-page
    input: prompt
    requires:
      - step: fetch-page
        result: true

  scoring:
    type: prompt-array
    input: prompt-list
    requires-one-of:
      - step: intake-check
        result: true
      - step: page-check
        result: true

  final-score:
    type: final-score
    input: prompt
    requires:
      - scoring
`;

export function up(db: DatabaseSync) {
  db.exec(`
    ALTER TABLE jobs ADD COLUMN passed_intake_description TEXT;
    ALTER TABLE jobs ADD COLUMN intake_fetch_pending INTEGER NOT NULL DEFAULT 0 CHECK (intake_fetch_pending IN (0, 1));
  `);
  db.prepare('UPDATE pipeline_config SET yaml = ? WHERE id = 1 AND yaml = ?').run(DEFAULT_PIPELINE_YAML, previousDefault);
  for (const { url } of db.prepare("SELECT url FROM jobs WHERE intake_check = 'passed' AND page_check = 'passed'").iterate() as Iterable<{ url: string }>) {
    refreshEvidenceDigests(db, url);
  }
}
