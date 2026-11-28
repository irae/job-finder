# Description fetching

A Job's description comes only from its Job Page. Intake's description is stored with the Job but never judged.

- **Fetching.** The Job Page backfill fetches every Job without a cached page. Any HTTP response is saved, including 4xx and 5xx; HTTP 429 defers the Job until a refresh time instead. Each saved page keeps its raw response on disk and the extracted Markdown description in the database.
- **Good description.** A 2xx Job Page with a nonblank extracted description. That text is the Job's description in Job detail and the `<Job>` a Judgment reads.
- **Not fetched.** No saved Job Page yet, including deferred Jobs. Not judged by Preview or Run until fetched.
- **Invalid.** A saved Job Page without a good description. Never judged, cannot be Starred, and hidden from every list except Starred (with "Show jobs with incomplete data" enabled in the Filters popup). Developers can set `SHOW_ALL_JOBS_IN_ARCHIVE=1` to list every Job in any state, labelled, in the Archived view.
- Nonblank text is not proof of a genuine, open posting. Checking that is parked as JEV Preflight (#31).
