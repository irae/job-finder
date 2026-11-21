# JEV in Job Finder

JEV answers the questions in a user-authored Prompt about a Job. It returns scores and choices, not generated prose. A Judgment is the result for one Job and one Prompt; the app does not supply its own eligibility or fit rules. The production reference is **one Job per request, with all questions from that Prompt in the request**.

## API and interpretation

The app posts JSON to `https://api.typesafe.ai/v1/systemone` with bearer auth from `TYPESAFE_API_KEY`. It pins `jev-1.14.0`: aliases can move, and thresholds calibrated against one model may not carry over. The response identifies the model that answered. See [System One](https://docs.typesafe.ai/api/system-one.md) and [Models](https://docs.typesafe.ai/models.md).

| Request field | In Job Finder |
| --- | --- |
| `model` | Pinned JEV model ID. |
| `state` | Prompt context with `<Job>` and optional `<Profile>` expanded once. `<Job>` is the nonblank Markdown description from a 2xx Job Page, otherwise the nonblank Intake description. It does not separately add title, company, or location. |
| `questions` | Map keyed by question ID. Each question contains its own instructions and, for Rating and Single Choice, criteria. IDs map answers back to questions; they do not tell JEV what evidence to use. |

| JEV type | App interpretation |
| --- | --- |
| `noul` | Yes/No probability. Apply the Prompt's threshold locally; an explicit rule can make a No a deal breaker. Silence in the posting is not evidence of eligibility. |
| `score` | Rating on ordered levels. The score and nearest level are informational. |
| `choice` | Selected option and probabilities. The app does not use it to hide Jobs. |

The app checks the response's model, answer IDs and types. Missing descriptions, missing required Profile content and invalid Prompts skip without calling JEV. Nonblank text is **not** proof that the posting is genuine, open, or complete. #25 found examples such as scam advisories and template errors. There is no JEV description-validation step.

## Persistence and repeat calls

The baseline from #08/#25 stores batch outcomes in `judgments` in SQLite. The row records the Job URL, Prompt ID, Prompt definition snapshot, input digest, result and evaluation time. Answered rows retain the model and answers, not the rendered description and résumé. The Inbox compares the saved digest with current inputs to detect stale answers; it applies current thresholds and deal-breaker rules without calling JEV. Missing, stale, failed and skipped results never hide Jobs. On that baseline, previews are not saved, batch does not look for an answer before calling, and usage is discarded.

**#26 is the follow-up, not part of the #25 baseline.** Its reuse key is `(Job URL, Prompt ID, input_digest)`. The existing digest is SHA-256 of the JSON serialization of `[requested model, original context template, prepared state and questions]`. It changes when the rendered description, included Profile, JEV-facing questions, or requested model changes. Thresholds and deal-breaker flags are local rules, so editing them needs no new call. No Prompt version counter is needed.

- Preview saves Judgments, including example URLs and unsaved Prompt drafts with stable identities, without adding examples or drafts to the live Inbox. A preview alone must not replace the Inbox's Judgment; a batch can adopt an exact matching result.
- Preview and batch return a matching saved `Answered` result before calling JEV. Cache hits make no call and add no duplicate Judgment. Failed and skipped outcomes are not reusable answers.
- Save `usage.input_tokens` and `usage.output_tokens` when JEV reports them; missing usage is unknown, not zero. Store usage once for each actual answered request, not for cache hits. If grouping is ever introduced, count usage once per outbound request, not once per Job. Usage is not an invoice or a complete log of failed attempts.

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

- **#17 smoke test:** adding Jobs to shared state moved one authorization Noul from **0.52 to 0.78**.
- **20-call comparison (2026-11-21):** three public Job examples, synthetic research questions, with and without the same real Profile. Compared solo calls and exact repeats against pairs, triples, and reversed triples. With a Profile, grouping saved **26.4%** input tokens for the pair and **37.3%** for the triple; without it, savings were **0.5%** and **3.4%**. All 20 requests used 69,390 input and 3,572 output tokens, about **$0.00291** at the documented rate.
- **The savings came with answer changes.** Grouping changed some No/unknown bands and one rounded fit category beyond the observed solo-repeat variation. There were no binary flips at 0.70 in this run. The sample was small and measured agreement, not correctness.

If revisiting grouping, compute each Job–Prompt digest **before** packing. Map wire question IDs back to the Job URL, Prompt ID and original question ID, and split the answers back into per-Job results. The study confirmed the per-Job keys survive reordering and repacking. The answers did not: preserve the actual request fingerprint and keep grouped results out of the solo cache. Test against solo repeats and the actual decision boundaries before considering grouped results for Inbox use.

## Data for research and tests

Research on real JEV behavior uses representative real inputs: Jobs, saved Prompts and the configured Profile where relevant. Work from a separate worktree or private scratch directory, not the `main` checkout. Read the configured `data/` and live SQLite database **read-only**. When an experiment needs writes, take a consistent SQLite backup into a private workspace and write to the copy. Live provider calls need maintainer approval and must stay within the approved attempt budget. Keep raw payloads, private inputs and credentials out of git; publish only shareable findings.

For local testing, prefer a private production copy in an isolated data directory. Keep committed test fixtures synthetic and stub JEV in automated tests. A research run against real JEV is not an automated test or permission to run the live batch.

## History and code

- Local tracker: #01 and #13 for API research, #17 for the smoke test, #08 for Judgment behavior, #25 for description extraction and input guards, #26 for saving and reusing answers. The November 21 grouping experiment's private evidence is not tracked.
- Git: `02acf45` merged the #08 integration; `afe55ad` merged #25. The #26 implementation began at `d6baed0`, with lookup and Inbox adoption clarified in `5068ef3`.
- Code: [`src/judgment/jev.ts`](../src/judgment/jev.ts) sends and parses calls; [`src/judgment/evaluate.ts`](../src/judgment/evaluate.ts) prepares and hashes inputs; [`src/store/judgments.ts`](../src/store/judgments.ts) stores and reads outcomes; [`src/store/description.ts`](../src/store/description.ts) selects the description.
