# Description fetching

A Job's Description comes from its stored per-source Description Check results: the Intake description (trimmed) if that result passed, otherwise the Job Page's extracted description if that result passed. Until the Description Check runs, the backfill records the Job Page result by the good-description rule below and no Intake description passes. Jobs that existed before the results were added were migrated with no JEV call: a good Job Page passed and the Intake description failed.

- **Fetching.** The Job Page backfill fetches every Job without a cached page. Any HTTP response is saved, including 4xx and 5xx; HTTP 429 defers the Job until a refresh time instead. Each saved page keeps its raw response on disk and the extracted Markdown description in the database.
- **Good description.** A 2xx Job Page with a nonblank extracted description. The Description is what Job detail shows and the `<Job>` a Judgment reads.
- **Unchecked.** No Description yet and no finished check, including Jobs without a saved Job Page and deferred Jobs. Not judged by Preview or Run.
- **Invalid.** The Job Page result failed and the Intake description did not pass. Never judged, cannot be Starred, and hidden from every list except Starred (with "Show jobs with incomplete data" enabled in the Filters popup). Developers can set `SHOW_ALL_JOBS_IN_ARCHIVE=1` to list every Job in any state, labelled, in the Archived view.
- Nonblank text is not proof of a genuine, open posting. Checking that is parked as JEV Preflight (#31).
