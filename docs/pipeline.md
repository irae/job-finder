# Pipeline

Choose a Description Check Prompt on `/pipeline`. It is a saved Prompt with one Yes / No Question and a Context template that uses `<Job>` and optionally `<JobMetadata>`. Yes means the text is a usable posting. With **None** selected, the worker makes no new checks or fetches; existing Descriptions stay as they are, and new Jobs stay Unchecked.

## From Intake to a Description

1. Intake saves the Job and responds without waiting for a check or fetch. The worker checks the trimmed Intake description, if present, as plain text.
2. If the Intake description is missing or fails, the worker uses the cached Job Page or fetches it if needed. It checks only a 2xx page with nonblank extracted Markdown. The raw response is saved on disk and the extraction in SQLite. HTTP 429 saves a deferral instead of a page.
3. The Description is the Intake description if it passed, otherwise the Job Page description if it passed. If neither passes and the page check is finished or the page was unusable, the Job is Invalid. Until then it is Unchecked.

SQLite holds the result of each source separately: passed, failed, or not checked. Reads use those results, not the current Threshold. Ordinary Judgments read the chosen Description in `<Job>`; Unchecked and Invalid Jobs cannot be scored in the Inbox or Runs. Existing Jobs with usable cached pages were migrated with the Job Page passed and the Intake description failed, without asking JEV or changing the Description used by downstream Judgments.

For a check, `<Job>` is the text under check. The step reuses an Answered Judgment for the same Job, Prompt and input digest, applying the Prompt's current Threshold. A Threshold-only edit does not change the digest or re-run completed checks. See [JEV in Job Finder](jev.md#persistence-and-repeat-calls) for what goes into the digest.

## Background worker

One in-process worker consumes Job IDs one at a time. Producers enqueue IDs, not Job data or Pipeline state. The worker loads the current state from SQLite and records each outcome before starting the next step. The small enqueue/consume interface keeps the worker independent of the queue implementation.

Startup and selection of a Prompt after **None** rebuild the queue from Unchecked Jobs. A deferred Job Page is re-enqueued when its recorded refresh time is due; the worker can process other Jobs meanwhile. JEV HTTP 429 waits and retries the same check using the Runs Retry-After policy. Other JEV failures log to the server console, save no Judgment, and leave the Job Unchecked without retrying it automatically in the same session. Shutdown stops the worker before closing SQLite. The test seam `pipeline.idle()` waits for the runnable queue to drain, not for future Job Page deferrals.

## Debug

Debug is a development tool for inspecting how the Pipeline handled a Job. It ships in production but is not a triage surface. In Job detail, the judgment mode switch offers **Debug** next to Inbox-like and Detailed (Detailed shows In use Prompts only). Debug shows:

- the result for each source (passed, failed or not checked), marked "migrated, not checked" when the migration set it without a Judgment
- which source is the Description
- the Job Page's HTTP status and fetch time
- the Description Check Prompt's saved Judgment for each source's current input digest, at the current Threshold
- the Final Score Prompt's Judgment

`GET /api/jobs/:id` returns the same data under `debug`; reading it makes no JEV calls, fetches or writes.

`/pipeline` shows how many Jobs are passed from Intake, passed from Job Page, Invalid and Unchecked, below the Description Check select. `GET /api/pipeline` returns them as `descriptionCounts`, read from the stored per-source results, so a Threshold change moves them only after the backfill runs. Archived and Applied Jobs count too.

## Job Page backfill

`GET /api/job-pages/backfill` is a manual diagnosis tool. The legacy backfill fetches uncached or due Job Pages and records their result from HTTP status and extraction alone; the single-Job fetch shared by the worker does not write check results.
