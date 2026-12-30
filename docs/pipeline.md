# Pipeline

`/pipeline` stores one YAML Pipeline definition and its Prompt bindings in SQLite. YAML declares named steps and their all-of (`requires`) and any-of (`requires-one-of`) dependencies; Prompt IDs stay in the binding pickers, not YAML. The flowchart previews the dependency graph. Description Check and Final Score are fixed specialized steps; ordinary `prompt` and `prompt-array` steps bind one or more saved Prompts. A Pipeline with missing or invalid bindings is disabled and an app-wide banner links to `/pipeline`. Saving a definition, changing bindings, or enabling a Pipeline never replays Jobs.

## From Intake to a Description

[Job ingestion](job-ingestion.md) explains this flow conceptually, with diagrams. This page is the reference.

1. Intake saves the Job and responds without waiting. With the Pipeline enabled, the worker starts at `fetch-page`. If that step detects a closure, the attempt ends without falling back or calling JEV.
2. `page-check` runs on an open 2xx page with usable extracted text. For a Job without a Description, `intake-check` is the fallback when the fetch is Inconclusive or the page check resolves no. A posting-site HTTP 429 defers the fetch instead of taking the fallback.
3. Scoring uses the passed Job Page in preference to the passed Intake description. An open Job with no Description is Invalid once its page was read and neither text passed, or once the [give-up rule](#closed-jobs) applies. Otherwise it is Unchecked, including when its Intake check could not run, or when a Pipeline Run rejects its Intake description and its page was never read.

SQLite holds the result of each source separately: passed, failed, or not checked. The give-up rule makes a Job Invalid by recording its Job Page as failed, although the page was never read. Reads use those results, not the current Threshold. Ordinary Judgments read the chosen Description in `<Job>`; Unchecked and Invalid Jobs cannot be scored in the Inbox.

For a check, `<Job>` is the text under check. The step reuses an Answered Judgment for the same Job, Prompt and input digest, applying the Prompt's current Threshold. A Threshold-only edit does not change the digest or re-run completed checks. See [JEV in Job Finder](jev.md#persistence-and-repeat-calls) for what goes into the digest.

## Resubmitted Jobs

Intake fetches live pages for new Jobs, resubmissions whose trimmed Intake description changed (including additions and removals), resubmitted Closed Jobs, and resubmitted Unchecked Jobs without a cached Job Page. It does not take resubmission as proof that a Job reopened. For a Closed Job whose result is final, Intake only updates the last-seen time. A changed Intake description on an Invalid Job discards its failed Job Page result, so the Job is Unchecked until a check settles it again. Existing Descriptions are kept until there is a meaningful update that passes Description Check. Work superseded by a new Intake revision cannot publish its result.

Intake fetches and Refresh Runs share the same live checks. The app compares open pages with the cached Job Page, or with a passed Intake description if no page is cached. It ignores formatting, temporary boilerplate, spelling fixes and minor edits. Adding or removing a term from the Candidate Preferences in use can make even a small edit meaningful; the Profile is not consulted. An equivalent page for a legacy Job is cached as a baseline without replacing its Intake-based Description or making its Judgments Stale. A meaningful change that passes becomes the new Description. If it also differs meaningfully from the previous Description, Job detail shows an **Updated** marker with the date, and an Inbox Job becomes Unread. List rows show the marker only while the Job is Unread and the update is less than 7 days old. A first Description is not an update. A meaningful change that fails Description Check on a Job with a Description closes the Job instead.

## Closed Jobs

Closed is separate from Invalid and from Apply Blocker. HTTP 404/410, a closed or empty ATS posting, a Workday HTTP 403 with `errorCode` `S22`, a redirect to a generic careers page, recognized closed-page text, and a failed Description Check on a meaningful update record distinct close reasons. A Browser Agent report of `job-not-found`, `job-unavailable`, or `job-closed` records both the Apply Blocker and its own close reason. Older `job-not-found` and `job-unavailable` reports are migrated to Closed without clearing the blocker.

A Closed Job keeps any Description, Judgments and valid cached Job Page. It leaves Inbox and Unread and clears Started. Starred and Applied Jobs that weren't Archived stay visible; other Closed Jobs are auto-archived. Starred, Applied and Archived show a Closed indicator with the reason. Apply remains available on Jobs that have not already been marked Applied.

A posting-site HTTP 429 records **Deferred** with a retry time; a Refresh Run does not wait or retry the Job in that Run. Every other HTTP 403, 5xx responses, network errors, pages without extractable text, and bot or JavaScript challenge walls are **Inconclusive**, not Closed. Deferred and Inconclusive checks preserve an existing Description and cached Job Page.

The **Give-up rule** in the [Glossary](../GLOSSARY.md) decides when a repeated Closed or Inconclusive result becomes final. Its time is `giveUpAfterHours` in [app config](../INSTALL.md#configuration--data-directory), default `48`. A result becomes final only when a check confirms it, not when the time passes. In detail:

- Results match by kind, not by reason: a 503 and a page without text belong to the same Inconclusive streak. A Closed result ends that streak.
- The first fetch that finds a Job Closed starts its Closed streak; a Browser Agent report does not. An Inconclusive check in between does not reset it.
- A Closed Job whose checks stay Inconclusive also becomes final, with its original close reason. It never becomes Invalid.
- For a Job without a Description, the Intake description is tried before giving up. If that check cannot run, the Job stays Unchecked.
- When the page was read but a Description Check could not run (`description-check-error`), the check is Inconclusive, resets both streaks and is never final.

A fetch that reopens a Job unarchives it only if closing archived it. Apply, marking Applied, posting an Apply Proof, and Restore on a Closed Job also clear Closed. All of them reset the streaks, so the Job can be checked again.

## Background worker

One in-process worker consumes Intake Job IDs one at a time from an async dispatcher. Producers enqueue IDs, not Job data or Pipeline state. The shared Pipeline engine loads the current state from SQLite and stages step progress separately from the last published attempt. Concurrent requests for the same Job and Intake revision normally share one attempt. If an Intake fetch is still pending, Intake waits for a non-Intake attempt to finish and then starts its own. Only a terminal outcome for the current revision replaces the published attempt. The engine holds each Job Page deferral's in-session snapshot and queued fetch step while other Jobs run. Restart discards unfinished progress without replay, but live fetches still honor the saved Retry-After time.

Intake enqueues new Jobs and the resubmissions described above. Refresh Runs enqueue Jobs that got a new Description, from the Job Page or from Intake. There is no startup replay or configuration/Prompt/Candidate-change catch-up. An attempt keeps the definition, bindings, Prompts, Candidate documents and Job evidence read when it starts. A Job Page 429 defers that Job until its recorded refresh time while other Jobs remain runnable; it is not a terminal step outcome. A JEV HTTP 429 waits on the shared cooldown gate and retries the same check; other JEV failures save no Judgment and record a last failure for that input. See [JEV in Job Finder](jev.md#persistence-and-repeat-calls). The standalone server handles SIGTERM and SIGINT through the app's `close()`, which stops the worker before closing SQLite. The test seam `pipeline.idle()` waits for the runnable queue to drain, not for future Job Page deferrals.

## Pipeline Runs

`/runs` is **Runs / Queue**. A Pipeline Run starts the current Pipeline from step 1 over a checkbox selection, using 1–8 parallel workers (default 4). It reuses cached Job Pages and existing Descriptions without re-fetching posting URLs. If an open Job has neither a Description nor a cached Job Page, a Pipeline Run tries a live fetch through the same checks as Intake, honoring any active Job Page deferral. Intake keeps running on its own serial worker and calls the same shared engine.

The selection is **Not run**, **Incomplete**, **Stale**, **Stopped**, or **Invalid**, or **All**. Not run, Incomplete, and Stale start checked. Archived, Started, Applied, and Closed Jobs are excluded from every selection. Stopped and Invalid Jobs are included only by their own checkbox or All. Stale ignores Description Check staleness, so editing only that Prompt does not select Jobs whose Descriptions already passed. Selection, counts and estimates read the same [retained Judgments](judgment-freshness.md#reading-the-inbox-from-retained-facts) as the Inbox. A Job without a retained Final Score Judgment is Incomplete, not Stale. The page renders immediately and counts the selection and an upper-bound JEV estimate asynchronously. Start stays disabled, with a link to `/pipeline`, while the Pipeline is disabled.

Confirming Start shows the selection, worker count, matching Job count, and upper-bound estimate (`up to N JEV calls · est. $X`). An unfinished Run with the same Pipeline digest and canonical selection resumes, including with a different worker count; Jobs that already reached an outcome are skipped. There is no separate start-fresh action. A different selection or digest abandons the unfinished Run. A completed Run does not resume. The Run's Job list and a snapshot of the Pipeline config are fixed at Start. If the Pipeline is disabled mid-Run, the Run stops and does not auto-start when it is enabled again.

The Queue panel stays on the SSE stream even when no Run is active. It shows the Description Check counts (also listed on `/pipeline`), Intake queue depth, deferred Job Pages with the earliest next retry, and in-flight Jobs from Intake, the active Run, and Preview, each linking to Job Debug. Both Run types share the Active Run panel, log, Stop button, sidebar live card, and JEV wait indicator. For a Pipeline Run the panel also shows scoring counters, tokens and estimated cost.

A passing Run moves an Invalid or Stopped Job into the Inbox the same way Intake and a single-Job retry do. After a Threshold or Deal-breaker change, recover Jobs with a Pipeline Run.

## Refresh Runs

Use a Refresh Run to re-fetch Job Pages in bulk, not to replay the scoring Pipeline. It shares the single Active Run slot and worker setting with Pipeline Runs. Concurrent live fetches are capped at 3 per backend, including Intake.

- **Visible Jobs** (default): Inbox, Starred, Started and Applied Jobs; skips Archived, Closed, Stopped, Invalid and Unchecked Jobs.
- **Closed Jobs**: Closed Jobs whose result is not final, including auto-archived and manually Archived Jobs, except Stopped Jobs.
- **Inconclusive**: Jobs whose last check was Inconclusive, Jobs whose 429 retry time has passed, and Unchecked Jobs. Skips Jobs still waiting for a 429 retry, Stopped and Invalid Jobs, final Closed Jobs, and Archived Jobs that are not Closed.
- **All**: the three groups together.

Visible and Closed Jobs checked within the last 7 days are skipped by default. Only a check that read the page or closed the Job counts, not a Deferred or Inconclusive one; if there is none, the time a checked Job Page was cached is used. Set the window to `0` to check all matching Jobs. The window never applies to Inconclusive, alone or as part of All. The confirmation shows the scope, days, workers, matching Job count and any Closed Jobs skipped because their result is final.

A Job without a Description goes through the same page check, Intake fallback and give-up rule as in Intake, even while the Pipeline is disabled.

The live and final summaries count Open, Updated (enqueued), Closed, Reopened, Deferred (429), Inconclusive, fallback JEV calls, and Jobs skipped during the Run. Closed and Inconclusive are also broken down by reason, shown as the stored codes. Updated counts every Description taken from a Job Page, including a Job's first. Enqueued means the Description was saved and the Job ID was queued for background scoring, not that scoring finished; it also counts Jobs that got their Description from Intake, which are not Updated. One Job can count as both Reopened and Updated. If the Pipeline is disabled, Descriptions are still saved and the next Pipeline Run that includes them can score them. If no Description Check Prompt is available, any text that needs checking makes the check Inconclusive; programmatic closure checks still run.

## Preview and manual retry

On `/judgment`, select a Job group and a Job. The groups are **Starred**, **Invalid**, **Best score**, **Lower score**, **Deal breakers**, **Not run**, **Incomplete**, **Stopped** and **Example Jobs**, with at most 20 Jobs per group. Example Jobs is always available. Best and Lower score use Inbox Jobs with a Final Score; Deal breakers uses the same resolved-answer rule as Hide deal breakers, including Stale answers. Not run means no Pipeline attempt outcome is recorded, including an attempt interrupted before recording one. Incomplete includes any required step error, even without a Final Score. Stopped Jobs are excluded from normal triage but available here to retry.

**Preview Pipeline** runs the current Pipeline through the same engine as Intake, joining a Job's existing attempt if one is in flight. On its own it runs the selected real Job. Together with **Run on every Job in this group** it runs the selected group in list order, skipping Closed Jobs. Previewing or retrying a single Closed Job reports that it is Closed. It is available for Invalid, Not run, Incomplete and Stopped Jobs, and for Jobs in the other real Job groups. Like a Pipeline Run, Pipeline Preview and manual retry only fetch live when an open Job has neither a Description nor a cached Job Page. The attempt records step and member outcomes, reuses exact Judgment digests and cached Job Pages, and persists normal Judgments, replacing a Job's retained Judgment only on an applicable success. A passing retry can move an Invalid or Stopped Job into the Inbox. It does not create a JEV batch or Run. A group preview stops when JEV returns HTTP 429 or the shared gate is already closed, keeps answers already obtained, and reports the Jobs it did not start. The Job that hit the 429 keeps running in the background, the same way a single-Job preview does. A Stop or a Job Page deferral applies to that Job only; the other Jobs still run. The Stale and Not judged actions on a Job also retry the current Pipeline from its entry; they do not fall back to refreshing one Prompt when Pipeline is disabled. A disabled Pipeline must be configured on `/pipeline` before retrying.

Individual saved Prompt Preview remains available for tuning. **Run on every Job in this group**, without Preview Pipeline, remains a JEV batch for the selected Prompt only. Example Jobs use checked-in text for Prompt Preview and never enter the Pipeline or triage.

For a Description Check Prompt's individual Preview, **Auto** checks the cached Job Page first, falling back to the Intake description when the page is unavailable or the check resolves no. Explicit **Intake description** and **Job Page** choices do not fall back to the other source. Individual Prompt Preview never fetches a missing Job Page. It does not change the source results or the Job's Description.

## Debug

Debug is a development tool for inspecting how the Pipeline handled a Job. It ships in production but is not a triage surface. Job detail and Pipeline Preview both offer **Inbox-like** for a summary, **Detailed** for the In use Judgments, and **Debug** for Pipeline diagnostics followed by the same Detailed content. Switching views does not run the Pipeline. Debug shows the latest attempt's step outcomes (`queued`, `finished`, `skipped`, `error` or `stopped`) and, for Prompt-array steps, each bound member's outcome. Its concise attempt log follows actual execution order. A Job Page 429 remains a deferral rather than a terminal step result; the recorded Job Page status and refresh time appear in the page-attempt diagnostics. It also shows:

- the result for each source (passed, failed or not checked)
- which source is the Description
- the latest recorded Job Page status and fetch time, including a 429 deferral, plus the last live check outcome and time, the number of Inconclusive checks, the current streak with its start time, and whether the result is final
- the Description Check Prompt's saved Judgment for each source's current input digest, at the current Threshold
- the Final Score Prompt's Judgment

`GET /api/jobs/:id` returns the same data under `debug`; reading it makes no JEV calls, fetches or writes.

`/pipeline` and Runs / Queue show how many Jobs are passed from Intake, passed from Job Page, Invalid and Unchecked. `GET /api/pipeline` returns them as `descriptionCounts`, read from the stored per-source results. A Threshold change does not move the counts until a later check records a new result. Archived and Applied Jobs count too. Closed Jobs without a Description are neither Invalid nor Unchecked and do not count.
