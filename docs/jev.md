# JEV in Job Finder

JEV answers the questions in a user-authored Prompt about a Job. It returns scores and choices, not generated prose. A Judgment is the result for one Job and one Prompt; the app does not supply its own eligibility or fit rules. The production reference is **one Job per request, with all questions from that Prompt in the request**.

## API and interpretation

The app posts JSON to `https://api.typesafe.ai/v1/systemone` with bearer auth from `TYPESAFE_API_KEY`. It pins `jev-1.14.0`: aliases can move, and thresholds calibrated against one model may not carry over. The response identifies the model that answered. See [System One](https://docs.typesafe.ai/api/system-one.md) and [Models](https://docs.typesafe.ai/models.md).

| Request field | In Job Finder |
| --- | --- |
| `model` | Pinned JEV model ID. |
| `state` | Prompt context with `<Job>` and optional `<JobMetadata>`, `<Profile>`, and `<CandidatePreferences>` expanded once. `<Job>` is the Job's Description: the Intake description or the Job Page's extracted Markdown, whichever passed. The [Description Check](pipeline.md) instead uses the text under check. `<JobMetadata>` renders the recognized fields of the latest stored Intake submission (never its description) as plain `Label: Value` lines with no header, quotes or delimiters, or `missing` when none is usable. Each value is collapsed onto one line with format characters removed. Without that pill, title, company and location are not added. `<Profile>` and `<CandidatePreferences>` insert the Markdown of the Profile and Candidate Preferences in use, chosen with **Use in Judgments** on the Candidate page; drafts that are not saved are never sent. `<Outlet>` inserts the Markdown rendering of the Job's included Questions and resolved results in Prompt ID order across all ordinary scoring steps (with probabilities, levels or options; no Prompt titles or kind labels, Stale badges, dates or models). Questions marked Exclude from Final Score and their answers are omitted. Prompt titles and kind labels are presentation metadata, not JEV evidence; this intentionally differs from the Detailed view. On `/judgment`, **JEV payload `state`** shows the same in-memory string the app sent (or, for a reused answer, the identically prepared string its digest matched). |
| `questions` | Map keyed by question ID. Each question contains its own instructions and, for Rating and Single Choice, criteria. IDs map answers back to questions; they do not tell JEV what evidence to use. |

| JEV type | App interpretation |
| --- | --- |
| `noul` | Yes/No probability. Apply the Prompt's threshold locally; an explicit rule can make a No a deal breaker. Silence in the posting is not evidence of eligibility. |
| `score` | Rating on ordered levels. The normalized score contributes to the Final Score used for ranking. |
| `choice` | Selected option and probabilities. The app does not use it to hide Jobs. |

The app checks the response's model, answer IDs and types. Ordinary scoring skips Jobs without a Description, missing required Candidate documents, and invalid Prompts. Nonblank text does not by itself make a usable posting; the configured Description Check Prompt decides whether it passes.

## Persistence and repeat calls

Runs select Inbox Jobs through `eligibleForJudgment`: a Job must not be Archived, and it must have a Description. Unchecked and Invalid Jobs are excluded, even for the All selection, and counted separately. This check is independent of the Prompt and is not the Judgment's Eligible answer. For `<Outlet>` Prompts, Runs also skip Jobs where any `In use` Prompt is Not judged and build `<Outlet>` from Answered or Stale `In use` Judgments.

`judgments` in SQLite keeps only answers. A row records the Job URL, Prompt ID, Prompt definition snapshot, input digest, answers, model, token usage when JEV reports it, and evaluation time; not the rendered description or Candidate documents.

- **Judgment reuse key** `(Job URL, prompt_id, input_digest)`. The per-Job `judgments.input_digest` is SHA-256 of `[requested model, context template, prepared state and questions]`; it changes with the description, the included Job Metadata, Profile, or Candidate Preferences, the expanded `<Outlet>`, the JEV-facing questions or the model. Thresholds and Deal breakers are applied locally on read, so editing them needs no call, except that an `<Outlet>` Prompt's digest changes when an upstream Threshold or Deal breaker edit changes the rendered `Result` or `Deal breaker` line. A matching row is reused with no JEV call and no new Judgment row.
- **Unique Prompt** is the Run resume key `(prompt_id, prompt_digest)`, not a Judgment reuse key. `prompt_digest` is the Job-independent SHA-256 of `JSON.stringify([model, context, jevQuestions(prompt), profileIfUsed, ...otherUsedCandidateDocuments])`. `context` is the template before substitution; `profileIfUsed` is the Profile content when the template includes `<Profile>` and an empty string otherwise. Candidate Preferences content is appended only if the template includes `<CandidatePreferences>`. Editing a Job description, its Job Metadata, a Threshold, or a Deal breaker does not change the Unique Prompt.
- **Description Check, individual Prompt Preview, JEV batch, Pipeline attempt, Run, and Click-to-judge write and reuse the same Judgment rows.** Individual Prompt Preview judges saved Prompts only; the server rejects drafts in the request. Example Job URLs are saved too, but are not Jobs, so lists never show them. On `/judgment`, a JEV batch judges up to 20 Jobs from the selected Preview Job group with one saved Prompt. Preview Pipeline runs one real Job through the current Pipeline and persists its ordinary Judgments and attempt outcome; it is neither a JEV batch nor a Run. A Run on `/runs` judges a selection of Inbox Jobs with one saved Prompt.
- **Preview never reads Stale data.** An individual Preview of an `<Outlet>` Prompt needs at least one Prompt in use, first judges every Not judged or Stale Prompt in use (reusing exact matches), and builds `<Outlet>` only when all of them are Answered for the current digest; otherwise it skips the `<Outlet>` Prompt's JEV call and reports the upstream problem. Passive saved-answer lookups return nothing for an `<Outlet>` Prompt unless every Prompt in use already has a fresh Answered row. Preview Pipeline follows graph dependencies and may reuse matching saved answers while recording each step's outcome.
- **Run telemetry lives alongside Judgments** in `jobs.sqlite` in WAL mode (see [ADR 0001](adr/0001-runs-single-db-and-unique-prompt-resume.md)). `runs` stores the Run snapshot and totals, `run_sessions` tracks each start or resume with its Prompt snapshot (sessions recorded before Candidate documents moved into the database may also hold a Profile path), `run_calls` records actual call attempts (including failures), and `run_events` records lifecycle and log events. During a Run, each call commits its telemetry immediately in the same transaction as its Judgment when answered. JEV batches, Previews, and Click-to-judge also record summary and call telemetry. Reuse adds no call row; failure adds no Judgment row.
- **Automatic resume** matches a stopped Run by Unique Prompt only if its last queue was not fully processed. A drained Run keeps its recorded stop reason, but a new Run can retry failed Jobs. A zero-match Selection does not discard an unfinished Run. Resume skips any URL with a non-429 attempt in that Run's `run_calls`, even if the attempt failed. It also skips URLs whose reused Judgments were already counted, as recorded in `run_events`. An HTTP 429 alone does not mark a URL as processed. Remaining Jobs still go through normal Judgment reuse.
- **HTTP 429 during a Run** pauses the queue, records the attempt and a wait event, and retries the same Job after `Retry-After` or a bounded backoff. It does not count toward Errors. Stop cancels the wait; a later resume can retry a Job that only got 429s. A Pipeline JEV 429 waits and retries the same check under the Runs Retry-After policy; unlike a Job Page 429 deferral, it is not a terminal step outcome. Broader error caching and cross-endpoint rate-limit handling remain open in #32.
- **Prompt and Candidate document problems are not Job states.** An invalid Prompt, or a Prompt whose referenced Candidate document is missing or blank, makes no call; the action reports the reason without discarding historical answers.
- **Reading state per Job and Prompt in use**: Unchecked or Invalid come from the per-source Description Check results; otherwise the newest row for the current digest is Answered, else the newest row with another digest is Stale (answers dimmed, still counted for the Final Score and completeness), else Not judged. Not judged and Stale answers never hide a Job.
- **Stale Run selection is not the Inbox badge.** The Run selection compares the newest saved answer digest with the current digest. The Inbox badge instead prefers any exact match. If inputs go A → B → A and both versions were answered, the Inbox shows Answered for A, while the Stale selection includes the Job because B was saved more recently. Running it reuses the existing A answer without calling JEV.
- Usage: save `usage.input_tokens` and `usage.output_tokens` when JEV reports them; missing usage is unknown, not zero. Store usage once for each actual answered request, not for cache hits. If grouping is ever introduced, count usage once per outbound request, not once per Job. Usage is not an invoice or a complete log of failed attempts.

## Context limits and cost

TypeSafe's docs checked on 2026-11-21 list these limits for `jev-1.14.0`:

| Limit | Default |
| --- | ---: |
| Shared state + all questions | 64k tokens per request |
| Shared state + any one question | 32k tokens per question |
| HTTP body | 32 MiB |

Both token limits apply; there is no separate question-count cap. Opt-in long context raises both to 262k, but TypeSafe documents it as slower and less accurate. Context overflow returns `400 max_tokens_exceeded`; see [Request rules](https://docs.typesafe.ai/api/errors.md).

We found no documented JEV tokenizer, count endpoint, or SDK helper. JEV reports token usage **after** evaluation and does not expose a per-question count. The grouping study used serialized UTF-8 bytes plus 1,024 bytes of framing allowance as a conservative proxy, targeting 48k for the full request and 24k for state plus the largest question. This was a heuristic with headroom, not a tokenizer or guaranteed upper bound.

At the rate documented on that date, estimated cost is `input_tokens × $0.042 / 1,000,000`; output tokens were free. Recheck pricing before projecting spend and use the provider dashboard for actual charges.

## Why we don't group Jobs in production

[TypeSafe's fan-out example](https://docs.typesafe.ai/cookbooks/parallel_questions.md) batches many questions over one unchanged document. That is not evidence that several Jobs in the same state produce interchangeable answers. TypeSafe also [warns about unrelated context](https://docs.typesafe.ai/model-jaggedness.md).

- **First JEV smoke test:** adding Jobs to shared state moved one authorization Noul from **0.52 to 0.78**.
- **20-call comparison (2026-11-21):** three public Job examples, synthetic research questions, with and without the same real Profile. Compared solo calls and exact repeats against pairs, triples, and reversed triples. With a Profile, grouping saved **26.4%** input tokens for the pair and **37.3%** for the triple; without it, savings were **0.5%** and **3.4%**. All 20 requests used 69,390 input and 3,572 output tokens, about **$0.00291** at the documented rate.
- **The savings came with answer changes.** Grouping changed some No/unknown bands and one rounded fit category beyond the observed solo-repeat variation. There were no binary flips at 0.70 in this run. The sample was small and measured agreement, not correctness.

If revisiting grouping, compute each Job–Prompt digest **before** packing. Map wire question IDs back to the Job URL, Prompt ID and original question ID, and split the answers back into per-Job results. The study confirmed the per-Job keys survive reordering and repacking. The answers did not: preserve the actual request fingerprint and keep grouped results out of the solo cache. Test against solo repeats and the actual decision boundaries before considering grouped results for Inbox use.

## Data for research and tests

Research on real JEV behavior uses representative real inputs: Jobs, saved Prompts and the configured Profile where relevant. Work from a separate worktree or private scratch directory, not the `main` checkout. Read the configured `data/` and live SQLite database **read-only**. When an experiment needs writes, take a consistent SQLite backup into a private workspace and write to the copy. Live provider calls need maintainer approval and must stay within the approved attempt budget. Keep raw payloads, private inputs and credentials out of git; publish only shareable findings.

For local testing, prefer a private production copy in an isolated data directory. Keep committed test fixtures synthetic and stub JEV in automated tests. A research run against real JEV is not an automated test or permission to run the live batch.

## History and code

- Tracker issues (private Forgejo): #01 and #13 for API research, #17 for the smoke test, #08 for Judgment behavior, #25 for description extraction and input guards, #26 for saving and reusing answers, #29 for triage views and answers-only persistence. The November 21 grouping experiment's private evidence is not tracked.
- Code: [`src/judgment/jev.ts`](../src/judgment/jev.ts) sends and parses calls; [`src/judgment/inputs.ts`](../src/judgment/inputs.ts) prepares and hashes inputs from the pills in [`src/judgment/pills.ts`](../src/judgment/pills.ts), with Job Metadata rendered by [`src/judgment/job-metadata.ts`](../src/judgment/job-metadata.ts); [`src/judgment/evaluate.ts`](../src/judgment/evaluate.ts) asks JEV; [`src/store/judgments.ts`](../src/store/judgments.ts) stores and reads outcomes; [`src/store/description.ts`](../src/store/description.ts) selects the description.
