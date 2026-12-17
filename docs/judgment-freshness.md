# How Job Finder knows a Judgment is Stale

Job Finder stores a hash of each Judgment’s inputs, not a Stale flag. Edit your Profile and only Prompts that read it see the change directly. Restore the original text and a previous answer can match again.

## Can we reuse this answer?

Job Finder reuses a saved answer when **Job URL, Prompt ID and input digest** all match. Reuse makes no JEV call and saves no new Judgment.

The [input digest](../src/judgment/inputs.ts) is a SHA-256 hash of the requested model, the Context template, the expanded text and the Questions sent to JEV. The template selects which evidence to include: the Description, Job Metadata, Profile, Candidate Preferences or `<Outlet>`.

For a Job with a Description, the [Inbox](../src/store/judgments.ts) compares digests for each Prompt:

| Saved answers | Inbox state |
| --- | --- |
| At least one exact match | **Answered** — show the newest matching answer, even if a later one used different inputs. |
| Only answers for other inputs | **Stale** — show the newest answer, but don’t reuse it in the Pipeline. |
| None | **Not judged** |

A failed call saves no Judgment. Stale answers can still affect ranking and Deal breaker filters, but they cannot stop a Pipeline attempt.

The [Description Check](pipeline.md#from-intake-to-a-description) uses the same key with the text under check. Editing a Threshold alone doesn’t rewrite the per-source results that determine the Job’s Description.

## When does a change reach the Final Score?

Suppose JEV returned **0.68**. Lowering the Threshold from **0.70** to **0.65** changes *no* to *yes* locally. Neither the Threshold nor the Deal breaker flag goes to JEV with that Question, so its Judgment stays Answered.

The Final Score Prompt reads [`<Outlet>`](../src/judgment/outlet.ts): the included Questions and their resolved answers. For a Yes / No Question this text includes the Threshold itself. Even lowering **0.70** to **0.69** changes the Final Score input, though the answer remains *no*. Excluded Questions contribute nothing.

The Pipeline requires every ordinary scoring Prompt to be Answered before evaluating the Final Score. If refreshing a Stale Judgment produces identical `<Outlet>` text and the other inputs match, the Pipeline reuses the saved Final Score Judgment.

The Inbox can still show a score without a Final Score Judgment. It marks that [average of ordinary Ratings](../test/functional/ranking.test.ts) Stale, even if all the Ratings are current.

## What do Runs compare?

**Selecting Jobs.** The [Stale selection](../src/runs/selection.ts) checks ordinary and Final Score Judgments, not Description Checks. It also includes eligible Jobs whose newest answer used different inputs. Suppose JEV answered version A, then B. [Restore A](../test/functional/pipeline-runs.test.ts) and the Inbox shows A as Answered, but a Run can still select the Job and reuse A without calling JEV.

**Resuming work.** An unfinished [Run](pipeline.md#pipeline-runs) resumes when the selection and Pipeline digest match. These hashes are independent of any one Job:

- A **Unique Prompt** pairs a Prompt ID with a [digest](../src/judgment/inputs.ts) of the model, template, Questions sent to JEV and only the Candidate documents the template uses.
- The [Pipeline digest](../src/runs/digest.ts) covers the normalized steps and bindings, each bound Unique Prompt, the Judge, both Candidate documents in use, Thresholds and Deal breaker flags.

A Threshold edit can therefore prevent a Run from resuming without invalidating the original probability.

## Where does this live in SQLite?

In `jobs.sqlite`, `prompts.definition` holds the Prompt as it is **now**. Each row in `judgments` keeps the Prompt as it was **when JEV answered**. Editing a Prompt leaves those rows intact.

| Column in `judgments` | What it records |
| --- | --- |
| `url`, `prompt_id` | Which Job and Prompt the answers belong to. |
| `input_digest` | The hash of the inputs used for this Judgment. The row doesn’t store the expanded text. |
| `definition` | A JSON snapshot of the Prompt, so a Stale Rating can still use its original scale. |
| `outcome` | The model and its answers, keyed by Question ID, in JSON. |
| `id`, `evaluated_at` | Row order and evaluation time. The highest matching `id` wins. |

The [`judgments_answered` index](../migrations/006_preview_judgments.sql) orders matches by `(url, prompt_id, input_digest, id DESC)`. The first three columns form a lookup key, not a uniqueness constraint. In [`jev_failures`](../migrations/023_pipeline_runs_schema.sql) they form the primary key: only the last failure for those inputs is kept. A successful answer clears it.

Neither `prompts` nor `pipeline_config` stores a digest. To [resume a Run](../src/store/runs.ts), Job Finder matches the newly computed Pipeline digest against `runs.pipeline_digest` and the selection against `runs.scope`. `run_jobs` keeps the original list, one row per `(run_id, url)`. Only rows with `status = 'pending'` remain to be processed.
