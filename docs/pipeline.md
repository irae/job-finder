# Pipeline

`/pipeline` stores one YAML Pipeline definition and its Prompt bindings in SQLite. YAML declares named steps and their all-of (`requires`) and any-of (`requires-one-of`) dependencies; Prompt IDs stay in the binding pickers, not YAML. The flowchart previews the dependency graph. Description Check and Final Score are fixed specialized steps; ordinary `prompt` and `prompt-array` steps bind one or more saved Prompts. A Pipeline with missing or invalid bindings is disabled and an app-wide banner links to `/pipeline`. Saving a definition, changing bindings, or enabling a Pipeline never replays Jobs.

## From Intake to a Description

1. Intake saves the Job and responds without waiting for a check or fetch. The worker checks the trimmed Intake description, if present, as plain text.
2. If the Intake description is missing or fails, the worker uses the cached Job Page or fetches it if needed. It checks only a 2xx page with nonblank extracted Markdown. The raw response is saved on disk and the extraction in SQLite. HTTP 429 saves a deferral instead of a page.
3. The Description is the Intake description if it passed, otherwise the Job Page description if it passed. If neither passes and the page check is finished or the page was unusable, the Job is Invalid. Until then it is Unchecked.

SQLite holds the result of each source separately: passed, failed, or not checked. Reads use those results, not the current Threshold. Ordinary Judgments read the chosen Description in `<Job>`; Unchecked and Invalid Jobs cannot be scored in the Inbox or Runs. The migration marks existing Jobs with usable cached pages as Job Page passed and Intake failed without asking JEV or changing the Description used by downstream Judgments. Unusable cached pages make the Job Invalid. Jobs without a cached page, including deferred fetches, stay Unchecked.

For a check, `<Job>` is the text under check. The step reuses an Answered Judgment for the same Job, Prompt and input digest, applying the Prompt's current Threshold. A Threshold-only edit does not change the digest or re-run completed checks. See [JEV in Job Finder](jev.md#persistence-and-repeat-calls) for what goes into the digest.

## Resubmitted Jobs

When a Source resends a Job, Intake enqueues it only if its trimmed Intake description differs byte for byte from the stored one, including one that was added or removed. Migrated Jobs follow the same rule. A changed description clears the Intake result and any Job Page result other than passed; the Job is Unchecked until the worker finishes, unless a passed Job Page still supplies its Description.

The worker checks the new Intake description if there is one, even when the Job already has a Description. If it passes, it becomes the Description, and downstream Judgments go Stale through their input digests. If it fails or is absent, a Job Page that already passed is kept without fetching again; otherwise the usual Job Page path runs. A check still running for the previous description cannot change the Job's per-source results; the worker checks the Job again with the new description.

## Background worker

One in-process worker consumes Job IDs one at a time. Producers enqueue IDs, not Job data or Pipeline state. The worker loads the current state from SQLite and stages step progress separately from the last published attempt. Only a terminal outcome for the current Intake revision replaces that published attempt. A Job Page deferral keeps its in-session snapshot and queued fetch step while other Jobs run; restart discards unfinished progress without replay. The small enqueue/consume interface keeps the worker independent of the queue implementation.

Only new Jobs and changed Intake descriptions enqueue work; there is no startup replay or configuration/Prompt/Candidate-change catch-up. Producers enqueue Job IDs only, and the worker reads definition, bindings, Prompts, Candidate documents and Job evidence from SQLite when an attempt starts. Each attempt keeps that snapshot. A Job Page 429 defers that Job until its recorded refresh time while other Jobs remain runnable; it is not a terminal step outcome. JEV HTTP 429 waits and retries the same check using the Runs Retry-After policy. Other JEV failures log to the server console and save no Judgment. The standalone server handles SIGTERM and SIGINT through the app's `close()`, which stops the worker before closing SQLite. The test seam `pipeline.idle()` waits for the runnable queue to drain, not for future Job Page deferrals.

## Preview and manual retry

On `/judgment`, select a Job group and a Job. The groups are **Starred**, **Invalid**, **Best score**, **Lower score**, **Deal breakers**, **Not run**, **Incomplete**, **Stopped** and **Example Jobs**, with at most 20 Jobs per group. Example Jobs is always available. Best and Lower score use Inbox Jobs with a Final Score; Deal breakers uses the same resolved-answer rule as Hide deal breakers, including Stale answers. Not run means no Pipeline attempt outcome is recorded, including an attempt interrupted before recording one. Incomplete includes any required step error, even without a Final Score. Stopped Jobs are excluded from normal triage but available here to retry.

**Preview Pipeline** runs the current Pipeline on one real Job through the same Job-ID queue and worker as Intake. It is available for Invalid, Not run, Incomplete and Stopped Jobs, and for Jobs in the other real Job groups. The attempt records step and member outcomes, reuses exact Judgment digests and cached Job Pages, and persists normal Judgments. A passing retry can move an Invalid or Stopped Job into the Inbox. It does not create a JEV batch or Run. The Stale and Not judged actions on a Job also retry the current Pipeline from its entry; they do not fall back to refreshing one Prompt when Pipeline is disabled. A disabled Pipeline must be configured on `/pipeline` before retrying.

Individual saved Prompt Preview remains available for tuning. **Run on every Job in this group** remains a JEV batch for the selected Prompt only; it is not a Pipeline run. Example Jobs use checked-in text for Prompt Preview and never enter the Pipeline or triage.

For a Description Check Prompt's individual Preview, the **Intake description**, **Job Page** and **Auto** radio buttons remain available. Auto follows the Pipeline order: check the Intake description first, then use the Job Page if Intake is missing or resolves no. Fetching a missing Job Page can therefore occur, as can two JEV calls. Explicit Intake and Job Page choices do not fall back to the other source. Looking up saved answers never fetches. Individual Prompt Preview does not change the source results or the Job's Description.

## Debug

Debug is a development tool for inspecting how the Pipeline handled a Job. It ships in production but is not a triage surface. Job detail and Pipeline Preview both offer **Inbox-like** for a summary, **Detailed** for the In use Judgments, and **Debug** for Pipeline diagnostics followed by the same Detailed content. Switching views does not run the Pipeline. Debug shows the latest attempt's step outcomes (`queued`, `finished`, `skipped`, `error` or `stopped`) and, for Prompt-array steps, each bound member's outcome. Its concise attempt log follows actual execution order. A Job Page 429 remains a deferral rather than a terminal step result; the recorded Job Page status and refresh time appear in the page-attempt diagnostics. It also shows:

- the result for each source (passed, failed or not checked), marked "migrated, not checked" when the migration set it without a Judgment
- which source is the Description
- the latest recorded Job Page attempt's HTTP status and time, including a 429 deferral
- the Description Check Prompt's saved Judgment for each source's current input digest, at the current Threshold
- the Final Score Prompt's Judgment

`GET /api/jobs/:id` returns the same data under `debug`; reading it makes no JEV calls, fetches or writes.

`/pipeline` shows how many Jobs are passed from Intake, passed from Job Page, Invalid and Unchecked, below the Description Check select. `GET /api/pipeline` returns them as `descriptionCounts`, read from the stored per-source results, so a Threshold change moves them only after the backfill runs. Archived and Applied Jobs count too.

## Job Page backfill

`GET /api/job-pages/backfill` is an emergency and diagnosis tool, used mostly on dev. It is also how to process Jobs rejected after a Threshold change, since nothing re-checks them automatically. It is a diagnostic/manual backfill, not Pipeline replay. It streams plain-text progress and refuses a second run while one is going (HTTP 409).

With a Description Check Prompt selected, it selects Jobs whose Job Page has not passed and that either have no Intake description or have a current-digest Intake check Judgment that resolves no at the current Threshold. Accepted intakes, Stale intake checks (no Judgment for the current input digest) and migrated Jobs whose Job Page passed are skipped; it never asks JEV about an Intake description. For each selected Job it fetches the Job Page when none is cached or its deferral is due, runs the Job Page check with hash reuse, and records the result. An Intake result that still says passed but now resolves no is recorded as failed, so the Description follows the current Threshold.

With **None**, it only fetches Job Pages for Unchecked Jobs and writes no results. In this mode it can also refresh a plain HTTP cache entry that now maps to a posting API. With a Prompt selected, it checks the cached page as-is unless a deferral is due.

A selection change stops the current backfill, including any JEV retry wait. Before recording results, the backfill revalidates the Intake and page against the current Prompt and Threshold. It skips work superseded by Intake or by the worker. The worker and backfill can still send overlapping fetch requests, so run the backfill when the queue is quiet.

The last lines report selected, fetched, checked, passed, Invalid, deferred and failed Jobs.
