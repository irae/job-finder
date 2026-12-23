# Pipeline

`/pipeline` stores one YAML Pipeline definition and its Prompt bindings in SQLite. YAML declares named steps and their all-of (`requires`) and any-of (`requires-one-of`) dependencies; Prompt IDs stay in the binding pickers, not YAML. The flowchart previews the dependency graph. Description Check and Final Score are fixed specialized steps; ordinary `prompt` and `prompt-array` steps bind one or more saved Prompts. A Pipeline with missing or invalid bindings is disabled and an app-wide banner links to `/pipeline`. Saving a definition, changing bindings, or enabling a Pipeline never replays Jobs.

## From Intake to a Description

1. Intake saves the Job and responds without waiting for a check or fetch. The worker checks the trimmed Intake description, if present, as plain text.
2. If the Intake description is missing or fails, the worker uses the cached Job Page or fetches it if needed. It checks only a 2xx page with nonblank extracted Markdown. The raw response is saved on disk and the extraction in SQLite. HTTP 429 saves a deferral instead of a page.
3. The Description is the Intake description if it passed, otherwise the Job Page description if it passed. If neither passes and the page check is finished or the page was unusable, the Job is Invalid. Until then it is Unchecked.

SQLite holds the result of each source separately: passed, failed, or not checked. Reads use those results, not the current Threshold. Ordinary Judgments read the chosen Description in `<Job>`; Unchecked and Invalid Jobs cannot be scored in the Inbox. Jobs without a cached page, including deferred fetches, stay Unchecked.

For a check, `<Job>` is the text under check. The step reuses an Answered Judgment for the same Job, Prompt and input digest, applying the Prompt's current Threshold. A Threshold-only edit does not change the digest or re-run completed checks. See [JEV in Job Finder](jev.md#persistence-and-repeat-calls) for what goes into the digest.

## Resubmitted Jobs

When a Source resends a Job, Intake enqueues it only if its trimmed Intake description differs byte for byte from the stored one, including one that was added or removed. A changed description clears the Intake result and any Job Page result other than passed; the Job is Unchecked until the worker finishes, unless a passed Job Page still supplies its Description.

The worker checks the new Intake description if there is one, even when the Job already has a Description. If it passes, it becomes the Description, and downstream Judgments that read it go Stale because their stored Description identity no longer matches. If it fails or is absent, a Job Page that already passed is kept without fetching again; otherwise the usual Job Page path runs. A check still running for the previous description cannot change the Job's per-source results; the worker checks the Job again with the new description.

## Background worker

One in-process worker consumes Intake Job IDs one at a time from an async dispatcher. Producers enqueue IDs, not Job data or Pipeline state. The shared Pipeline engine loads the current state from SQLite and stages step progress separately from the last published attempt. Concurrent requests for the same Job and Intake revision share one attempt. Only a terminal outcome for the current revision replaces the published attempt. The engine holds each Job Page deferral's in-session snapshot and queued fetch step while other Jobs run; restart discards unfinished progress without replay.

Only new Jobs and changed Intake descriptions enqueue fresh Intake work; there is no startup replay or configuration/Prompt/Candidate-change catch-up. An attempt keeps the definition, bindings, Prompts, Candidate documents and Job evidence read when it starts. A Job Page 429 defers that Job until its recorded refresh time while other Jobs remain runnable; it is not a terminal step outcome. A JEV HTTP 429 waits on the shared cooldown gate and retries the same check; other JEV failures save no Judgment and record a last failure for that input. See [JEV in Job Finder](jev.md#persistence-and-repeat-calls). The standalone server handles SIGTERM and SIGINT through the app's `close()`, which stops the worker before closing SQLite. The test seam `pipeline.idle()` waits for the runnable queue to drain, not for future Job Page deferrals.

## Pipeline Runs

`/runs` is **Runs / Queue**. It starts one Pipeline Run at a time: the current Pipeline from step 1 over a checkbox selection, using 1–8 parallel workers (default 4). Intake keeps running on its own serial worker and calls the same shared engine. Run workers prefer Job Page backends with fewer fetches already in flight, capped at 3 per backend. A second caller for a Job already in flight on the same Intake revision waits and shares that attempt.

The selection is **Not run**, **Incomplete**, **Stale**, **Stopped**, or **Invalid**, or **All**. Not run, Incomplete, and Stale start checked. Archived, Started, and Applied Jobs are excluded from every selection. Stopped and Invalid Jobs are included only by their own checkbox or All. Stale ignores Description Check staleness, so editing only that Prompt does not select Jobs whose Descriptions already passed. Selection, counts and estimates read the same [retained Judgments](judgment-freshness.md#reading-the-inbox-from-retained-facts) as the Inbox. A Job without a retained Final Score Judgment is Incomplete, not Stale. The page renders immediately and counts the selection and an upper-bound JEV estimate asynchronously. Start stays disabled, with a link to `/pipeline`, while the Pipeline is disabled.

Confirming Start shows the selection, worker count, matching Job count, and upper-bound estimate (`up to N JEV calls · est. $X`). An unfinished Run with the same Pipeline digest and canonical selection resumes, including with a different worker count; Jobs that already reached an outcome are skipped. There is no separate start-fresh action. A different selection or digest abandons the unfinished Run. A completed Run does not resume. The Run's Job list and a snapshot of the Pipeline config are fixed at Start. If the Pipeline is disabled mid-Run, the Run stops and does not auto-start when it is enabled again.

The Queue panel stays on the SSE stream even when no Run is active. It shows the Description Check counts (also listed on `/pipeline`), Intake queue depth, deferred Job Pages with the earliest next retry, and in-flight Jobs from Intake, the active Run, and Preview, each linking to Job Debug. The Active Run panel shows status, sessions, the shared JEV 429 wait (or "checking JEV availability" while a probe is in flight), Job and JEV counters, tokens, estimated cost, elapsed time and ETA, a scrollable log, and Stop. The sidebar live card appears only for an active Pipeline Run.

A passing Run moves an Invalid or Stopped Job into the Inbox the same way Intake and a single-Job retry do. After a Threshold or Deal-breaker change, recover Jobs with a Pipeline Run. Do not use Job Page backfill for that.

## Preview and manual retry

On `/judgment`, select a Job group and a Job. The groups are **Starred**, **Invalid**, **Best score**, **Lower score**, **Deal breakers**, **Not run**, **Incomplete**, **Stopped** and **Example Jobs**, with at most 20 Jobs per group. Example Jobs is always available. Best and Lower score use Inbox Jobs with a Final Score; Deal breakers uses the same resolved-answer rule as Hide deal breakers, including Stale answers. Not run means no Pipeline attempt outcome is recorded, including an attempt interrupted before recording one. Incomplete includes any required step error, even without a Final Score. Stopped Jobs are excluded from normal triage but available here to retry.

**Preview Pipeline** runs the current Pipeline through the same engine as Intake, joining a Job's existing attempt if one is in flight. On its own it runs the selected real Job. Together with **Run on every Job in this group** it runs every Job in the selected group, in list order. It is available for Invalid, Not run, Incomplete and Stopped Jobs, and for Jobs in the other real Job groups. The attempt records step and member outcomes, reuses exact Judgment digests and cached Job Pages, and persists normal Judgments, replacing a Job's retained Judgment only on an applicable success. A passing retry can move an Invalid or Stopped Job into the Inbox. It does not create a JEV batch or Run. A group preview stops when JEV returns HTTP 429 or the shared gate is already closed, keeps answers already obtained, and reports the Jobs it did not start. The Job that hit the 429 keeps running in the background, the same way a single-Job preview does. A Stop or a Job Page deferral applies to that Job only; the other Jobs still run. The Stale and Not judged actions on a Job also retry the current Pipeline from its entry; they do not fall back to refreshing one Prompt when Pipeline is disabled. A disabled Pipeline must be configured on `/pipeline` before retrying.

Individual saved Prompt Preview remains available for tuning. **Run on every Job in this group**, without Preview Pipeline, remains a JEV batch for the selected Prompt only. Example Jobs use checked-in text for Prompt Preview and never enter the Pipeline or triage.

For a Description Check Prompt's individual Preview, the **Intake description**, **Job Page** and **Auto** radio buttons remain available. Auto follows the Pipeline order: check the Intake description first, then use the Job Page if Intake is missing or resolves no. Fetching a missing Job Page can therefore occur, as can two JEV calls. Explicit Intake and Job Page choices do not fall back to the other source. Looking up saved answers never fetches. Individual Prompt Preview does not change the source results or the Job's Description.

## Debug

Debug is a development tool for inspecting how the Pipeline handled a Job. It ships in production but is not a triage surface. Job detail and Pipeline Preview both offer **Inbox-like** for a summary, **Detailed** for the In use Judgments, and **Debug** for Pipeline diagnostics followed by the same Detailed content. Switching views does not run the Pipeline. Debug shows the latest attempt's step outcomes (`queued`, `finished`, `skipped`, `error` or `stopped`) and, for Prompt-array steps, each bound member's outcome. Its concise attempt log follows actual execution order. A Job Page 429 remains a deferral rather than a terminal step result; the recorded Job Page status and refresh time appear in the page-attempt diagnostics. It also shows:

- the result for each source (passed, failed or not checked)
- which source is the Description
- the latest recorded Job Page attempt's HTTP status and time, including a 429 deferral
- the Description Check Prompt's saved Judgment for each source's current input digest, at the current Threshold
- the Final Score Prompt's Judgment

`GET /api/jobs/:id` returns the same data under `debug`; reading it makes no JEV calls, fetches or writes.

`/pipeline` and Runs / Queue show how many Jobs are passed from Intake, passed from Job Page, Invalid and Unchecked. `GET /api/pipeline` returns them as `descriptionCounts`, read from the stored per-source results. A Threshold change does not move the counts until a later check records a new result. Archived and Applied Jobs count too.

## Job Page backfill

`GET /api/job-pages/backfill` is an emergency and diagnosis tool, used mostly on dev. It is a diagnostic/manual backfill, not Pipeline replay, and it is not how to recover Jobs after a Threshold or Deal-breaker change; use a Pipeline Run for that. It streams plain-text progress and refuses a second run while one is going (HTTP 409).

With a Description Check Prompt selected, it selects Jobs whose Job Page has not passed and that either have no Intake description or have a current-digest Intake check Judgment that resolves no at the current Threshold. Accepted intakes and Stale intake checks (no Judgment for the current input digest) are skipped; it never asks JEV about an Intake description. For each selected Job it fetches the Job Page when none is cached or its deferral is due, runs the Job Page check with hash reuse, and records the result. An Intake result that still says passed but now resolves no is recorded as failed, so the Description follows the current Threshold.

With **None**, it only fetches Job Pages for Unchecked Jobs and writes no results. In this mode it can also refresh a plain HTTP cache entry that now maps to a posting API. With a Prompt selected, it checks the cached page as-is unless a deferral is due.

A selection change stops the current backfill, including any JEV retry wait. Before recording results, the backfill revalidates the Intake and page against the current Prompt and Threshold. It skips work superseded by Intake or by the worker. The worker and backfill can still send overlapping fetch requests, so run the backfill when the queue is quiet.

The last lines report selected, fetched, checked, passed, Invalid, deferred and failed Jobs.
