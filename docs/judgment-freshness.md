# How Job Finder knows a Judgment is Stale

Job Finder keeps one Judgment per Job and scoring Prompt, plus the identities of the inputs it used. It never stores a Stale flag. Every read compares those identities with today's Prompt, Candidate documents and Job evidence in SQLite, as [ADR 0006](adr/0006-judgment-freshness-without-a-memory-cache.md) decides. Edit your Profile and only Judgments of Prompts that read it turn Stale. Restore the text before anything replaced those Judgments and they match again.

## What is stored and what is derived

| Stored in SQLite | Derived on every read |
| --- | --- |
| The retained Judgment for each Job and ordinary scoring or Final Score Prompt: answers, model, token usage, the Prompt definition as JEV saw it, and its evaluation time | Answered, Stale or Not judged for each Prompt |
| The identities of the inputs that Judgment read: its Unique Prompt digest and, only for the evidence the template uses, the Description, Job Metadata and Outlet digests | Incomplete, and the Stale count in the sidebar |
| For each Job, the identities of its current Description and Job Metadata, kept up to date by Intake, Job Page checks and per-source results | The Final Score, ranking, Deal breakers and Yes / No filters at today's Thresholds |
| Ranking facts from each retained answer: Yes / No probabilities and normalized Ratings | Which Jobs a Run's Stale, Incomplete or Not run selection contains |
| Outlet evidence for a Final Score Judgment (see below) and the Job's last-judged time | Whether a Final Score Judgment's Outlet still holds |

Saving a Prompt, changing a Pipeline binding or switching Candidate documents writes nothing per Job or per Judgment, now or on the next read. The next request computes each Unique Prompt digest once and compares it with the stored identities.

A passed Job Page takes precedence over a passed Intake description. When a [live check](pipeline.md#refresh-runs) saves an equivalent Job Page as a baseline for a legacy Job, it keeps the Intake-based Description, so the new baseline alone does not make any Judgment Stale. A meaningfully updated page that passes Description Check changes the Description identity; Judgments that read it go Stale until rescored. Closing a Job preserves its Description and retained Judgments.

## Can we reuse this answer?

Job Finder reuses a saved answer when **Job URL, Prompt ID and input digest** all match. Reuse makes no JEV call and saves no new Judgment. The first answer saved for that key wins; a later identical answer counts as reuse.

The [input digest](../src/judgment/inputs.ts) is a SHA-256 hash of the requested model, the Context template, the expanded text and the Questions sent to JEV. The template selects which evidence to include: the Description, Job Metadata, Profile, Candidate Preferences or `<Outlet>`.

Scoring, both Description Check sources, Example Jobs and Preview share this exact-hit lookup. A scoring hit on an answer that is not the Job's retained Judgment adopts it under the replacement rule below.

## One Judgment per Job and Prompt

A real Job keeps at most one Judgment for each ordinary scoring Prompt and for the Final Score Prompt. **Only a successful answer for inputs that still apply when it arrives replaces it**, atomically with its stored facts. A failed call, a 429, a cancellation or an edit replaces nothing. A late result for inputs that were current when the call started but not when it returned is discarded. A Stale Judgment stays and keeps ranking the Job.

Suppose a Prompt's Judgment A was answered under version A:

- **Edit to B, then restore A before any call.** A was never replaced, so it is current again with no call.
- **Edit to B and judge the Job.** Answer B replaces A, which is deleted. Restoring version A now asks JEV again.
- The exception is an answer a Description Check or an Example Job also relies on. Replacement never deletes it, so restoring A and judging the Job adopts it without a call.

Description Checks keep their own answers for each source and text under check, and Example Jobs keep their own answers. Neither is limited to one per Job.

## Reading the Inbox from retained facts

The [Inbox](../src/store/inbox.ts) reads only the retained Judgment for each Job and Prompt. For a Job with a Description:

| Retained Judgment | State |
| --- | --- |
| Its stored identities equal today's for the evidence the Prompt reads | **Answered** |
| Any identity differs, or was never verified (see [Upgrading](#upgrading-an-existing-database)) | **Stale**: shown dimmed, still ranks and still counts for Deal breakers and completeness |
| None | **Not judged** |

Answers saved without retained facts never count for a Job: an Example Preview on a real Job URL, a Description Check, or a row the upgrade could not rule out as a Description Check. A Job whose only answer is such a row is Not judged and Incomplete.

SQLite filters, counts, orders and pages Jobs with these facts in one query, and Job Finder loads full answers only for the page it returns. The exception is a Final Score that the Outlet evidence below cannot decide without rendering: the list and Run selection then load that Job's upstream answers and render its Outlet. Counts, Job detail with its previous and next Jobs, the Judgment screen's Job groups, the Browser Agent, Run selection and estimates, and the Final Score Preview's saved-answer lookup read the same retained facts, so they agree with the list.

A Threshold or Deal breaker edit compares the stored probability with the new Threshold. The Judgment stays Answered.

## When does a change reach the Final Score?

Suppose JEV returned **0.68**. Lowering the Threshold from **0.70** to **0.65** changes *no* to *yes* locally. Neither the Threshold nor the Deal breaker flag goes to JEV with that Question, so its Judgment stays Answered.

The Final Score Prompt reads [`<Outlet>`](../src/judgment/outlet.ts): the included Questions and their resolved answers. For a Yes / No Question this text includes the Threshold itself. Even lowering **0.70** to **0.69** changes the Final Score input, though the answer remains *no*. Excluded Questions contribute nothing. Prompt titles, evaluation dates and Stale badges are not in Outlet.

**Outlet evidence.** Each retained answer stores an answer digest of its saved answers and Prompt definition. A Final Score Judgment also stores the SHA-256 of the exact Outlet text it read and a [recipe](../src/judgment/outlet.ts) of three digests:

- **Full:** the renderer version and, for each Prompt in use, its included Questions and the answer digest or the answerless state it read.
- **Answers:** the same without the Question settings: each Prompt's included Question IDs and its answer digest or state. Left out when an upstream answer was Stale, so the recipe is full-only and step 2 below never applies.
- **Printed:** the Outlet rendered with each answer reduced to whether every Yes / No probability meets today's Threshold. It captures what configuration can change in the text: display names, instructions, printed Thresholds, results and Deal breaker lines.

Job Finder decides in that order, for each Job:

1. The full digest matches: the Outlet is unchanged.
2. The answers digest matches and every upstream answer is current: the Outlet is unchanged exactly when the printed digest matches. JEV-facing settings are then the same on both sides, so only the printed settings can change the text. An included Threshold or display name edit is therefore decided without rendering each Job's full Outlet.
3. Otherwise Job Finder renders today's Outlet for that Job and compares the digest. This happens for a Final Score whose upstream answers changed, and while an upstream answer is Stale. Excluding, including or reordering an included Question changes the answers digest of every Job with a Final Score, so the next reads render each of them until those Jobs are judged again.

Two different upstream answers that print the same text therefore keep the Final Score current. A changed printed Threshold makes it Stale, and so does a Threshold change below the printed precision that flips a result.

The Pipeline requires every ordinary scoring Prompt to be Answered before evaluating the Final Score. If refreshing a Stale Judgment produces identical `<Outlet>` text and the other inputs match, the Pipeline reuses the retained Final Score Judgment.

The Inbox can still show a score without a Final Score Judgment. It marks that [average of ordinary Ratings](../test/functional/ranking.test.ts) Stale, even if all the Ratings are current.

## Last judged

A Job's last-judged time is the newest evaluation time any answer has had for one of its Prompts in use or its Final Score Prompt. It is stored with the retained Judgment, so adopting an older shared answer, or deleting a replaced one, never moves it back. Sorting by Last judged reads it directly.

## What do Runs compare?

**Selecting Jobs.** The [Stale selection](../src/runs/selection.ts) checks the retained ordinary and Final Score Judgments, not Description Checks, with the same stored facts as the Inbox. Other answers saved for the Job URL, such as an Example Preview, do not select a Job. A missing Final Score Judgment makes a Job Incomplete for a Run, not Stale.

**Resuming work.** An unfinished [Run](pipeline.md#pipeline-runs) resumes when the selection and Pipeline digest match. These hashes are independent of any one Job:

- A **Unique Prompt** pairs a Prompt ID with a [digest](../src/judgment/inputs.ts) of the model, template, Questions sent to JEV and only the Candidate documents the template uses.
- The [Pipeline digest](../src/runs/digest.ts) covers the normalized steps and bindings, each bound Unique Prompt, the Judge, both Candidate documents in use, Thresholds and Deal breaker flags.

A Threshold edit can therefore prevent a Run from resuming without invalidating the original probability.

## Where does this live in SQLite?

In `jobs.sqlite`, `prompts.definition` holds the Prompt as it is **now**. Each row in `judgments` keeps the Prompt as it was **when JEV answered**. Editing a Prompt leaves those rows intact.

| Column in `judgments` | What it records |
| --- | --- |
| `url`, `prompt_id` | Which Job and Prompt the answers belong to. |
| `input_digest` | The hash of the inputs used for this Judgment. The row doesn't store the expanded text. |
| `definition` | A JSON snapshot of the Prompt, so a Stale Rating can still use its original scale. |
| `outcome` | The model and its answers, keyed by Question ID, in JSON. |
| `id`, `evaluated_at` | Row order and evaluation time. IDs can be reused after a delete. |

`judgment_facts` has one row per real Job and scoring Prompt, pointing at the retained row in `judgments`:

| Column in `judgment_facts` | What it records |
| --- | --- |
| `judgment_id`, `input_digest`, `evaluated_at` | The retained answer. |
| `unique_prompt_digest`, `description_digest`, `job_metadata_digest`, `outlet_digest` | The identities it read; NULL for evidence the template doesn't use, or when the upgrade could not verify them. |
| `noul_probabilities`, `normalized_ratings` | Ranking and filter facts. |
| `answer_digest`, `outlet_recipe` | Outlet evidence. |
| `non_scoring_use` | A Description Check or Example Job also relies on this answer, so replacement keeps the row. |
| `last_judged_at` | The last-judged time for this Job and Prompt. |

`jobs.description_digest` and `jobs.job_metadata_digest` hold the current evidence identities. A NULL Description digest means the Job has no active Description: it may be Unchecked, Invalid, or Closed without a checked Description.

The [`judgments_answered` index](../migrations/006_preview_judgments.sql) orders matches by `(url, prompt_id, input_digest, id DESC)`. The first three columns form a lookup key, not a uniqueness constraint. In [`jev_failures`](../migrations/023_pipeline_runs_schema.sql) they form the primary key: only the last failure for those inputs is kept. A successful answer clears it.

Neither `prompts` nor `pipeline_config` stores a digest. To [resume a Run](../src/store/runs.ts), Job Finder matches the newly computed Pipeline digest against `runs.pipeline_digest` and the selection against `runs.scope`. `run_jobs` keeps the original list, one row per `(run_id, url)`. Only rows with `status = 'pending'` remain to be processed.

## Upgrading an existing database

Migrations 024–029 run on the first startup after the upgrade, offline and without JEV calls or fetches. Back up `jobs.sqlite` first; with the app stopped, copying the data directory is enough. [Migration 029](../migrations/029_retain_one_judgment.ts) deletes superseded scoring answers and cannot be undone without that copy.

- 024 stores each Job's Description and Job Metadata identities. 025–028 add `judgment_facts`.
- 029 keeps, for each real Job and scoring Prompt, the newest answer for today's inputs, or else the newest answer, and deletes the rest of that Prompt's scoring answers. Ordinary Prompts go first; a Final Score answer is checked against the Outlet rendered from the kept answers. Only answers whose old digest matches today's inputs get identities. The others stay visible and Stale until a Preview or Run certifies them. The last-judged time comes from every answer, including the deleted ones.
- 029 keeps Run history, Description Check answers, answers that may be Description Checks, and answers on Example Job URLs.
- Each migration runs in its own transaction. If 029 fails, nothing is deleted and the next startup retries it.
- On a copy of a live database with 8,135 Jobs and 37,012 Judgments, 029 kept 21,367 rows and took about 4.5 s, peaking near 270 MiB of process memory.
- SQLite reuses the freed pages but doesn't shrink the file: it grew slightly in that test. Run `VACUUM` with the app stopped to reclaim the space.

The pruning is a one-time migration. Afterwards, replacement keeps storage bounded without a cleanup schedule.
