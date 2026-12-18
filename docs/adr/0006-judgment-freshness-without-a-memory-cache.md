# Derive Judgment freshness in SQLite without a cross-request memory cache

Job Finder runs with little memory and can sleep for days, so the first Inbox request after a restart matters more than repeated requests to a warm process. Keep input digests and the answer values needed for ranking and filtering in SQLite, and derive Stale and Incomplete when reading. Reuse work within a request, but do not keep a cross-request cache of Jobs, Judgments or rankings: it consumes memory between requests and must be rebuilt when the process starts.

## Consequences

- Editing a Prompt, the Pipeline or a Candidate document changes what we compare against. It must not rewrite every Job or invalidate a table of saved display states.
- Keep one Judgment per Job and ordinary scoring or Final Score Prompt. A successful, applicable answer replaces the previous one. A failed call or an edit does not: a Stale answer can still rank a Job and count toward completeness.
- Restoring earlier inputs after replacement may require another JEV call. We accept that cost rather than keep and search superseded answers. This retention decision does not discard [Run history](0004-pipeline-runs-and-shared-engine.md) or collapse the two sources of a Description Check.
