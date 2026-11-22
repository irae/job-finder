# Light redesign (#36): report

Two self-contained prototypes in this folder, both styled from `ui/jobs.css` and `ui/judgment.css`:

- `now.html`: the app with today's features only.
- `full.html`: the app with all features, as a workable MVP.

Open either HTML file directly from disk. No server, external assets, or live JEV calls are required. Original posting links intentionally leave the file. Each prototype embeds Jobs, Prompts and Judgment answers from a private copy of the live database taken 2026-11-21.

## Now prototype: shared visual refinements

- Matched the warm Unread styling, sand Choice pills, fixed salary line, stronger deal-breaker treatment, quiet dotted Not judged state, and right-aligned Rating gauges. Lists cap at four; Job detail shows all saved Ratings.
- Put the one-Job Preview below the editor, kept the Starred-only Run and read-only Profile, and opened full Questions by default in Detailed. Sample and batch workflows, Prompt versions, and click-to-judge stay in `full.html`.
- Checked `now.html` from `file://` in Chromium with networking disabled, on desktop and at phone width. No additional JEV calls.

## Full prototype: maintainer review pass

- **Judgment:** moved Preview to the bottom as an Inbox-like list. Sample shows up to 25 Jobs, optionally reserving two slots each for top and bottom scored Jobs; the unfinished option fills the remaining slots with Not judged before Stale. Opening a Preview Job, Previous/Next, and returning to the list keep that Sample in scope. The estimate is for a real Preview; this file only reads saved answers.
- **Prompt versions:** the Versions dialog recovers a snapshot as a draft; saving allocates a new version number. The initial history is reconstructed from saved Judgment definitions, not a production version log. Rating bar priority and semantic pill styles are saved locally when browser storage is available.
- **Runs:** kept the diagnosis dashboard, with original mixed logs split by Prompt/version where recoverable. A batch Run starts from Runs, pins one Prompt version, streams counters and a read-only event log, and can stop and resume on the same record. Batch progress and errors are simulated; the file makes no calls and writes no Judgments.
- **Inbox and Job detail:** a light orange wash and warm brown titles for Unread Jobs, salary in a fixed spot, aligned Rating stacks capped at four, a fading filter hint, and stronger deal-breaker tags. Eligibility pills derive from saved answers: insufficient evidence is Review. Detailed shows full Questions without expanding them; its Yes / No threshold marker is subdued.
- **Restored:** keyboard shortcuts and hints, Mark all read for the visible filtered view with Undo, and Stale Jobs sorted after other Jobs.
- **Judge from the list:** Not judged has a quiet dotted border and only looks like a button on hover or keyboard focus. Unread Jobs succeed and reappear at their sorted position after a slow scroll; Read Jobs time out and keep their row unchanged. CircleCI’s Senior Software Engineer, Query starts Read to test the timeout. Clicking a Stale score refreshes the outdated answers; Allstate starts with a Stale score.
- **Offline check:** opened `full.html` via `file://` in Chromium with networking disabled and checked Sample navigation, recovery to a new Prompt version, bar order, bulk read/Undo, and batch stop/resume. The expanded snapshot uses 47 Jobs from the isolated copy. The review pass spent zero additional JEV calls.

## Dropped as exaggerated

From the Jobs screen prototype:

- **Rank numbers (1., 2., …)**: the Final Score already ranks the list, and the numbers change whenever a filter changes.
- **"Why this rank?" peek**: the answer tags in each row already say why.
- **Eligibility badges and "Hide Ineligible"**: dropped on purpose. A Yes / No deal breaker tag carries the same signal from a real Question, and Hide deal breakers replaces the toggle.
- **"Interests you" / "Check before applying" lists**: they restate the answers as invented prose. The tags and the Detailed view cover them.
- **Role summary panel**: it needs a summary model that writes text, which JEV does not do.
- **Judgment history panel**: too much for triage. `full` keeps it as debug data inside the Detailed view.
- **Uncertain and Unknown bands, and the Tiebreaker note**: the Tiebreaker was dropped, and the Threshold now decides yes or no.
- **Keyboard shortcuts and their hint bar, mark all read, sorting Stale to the bottom**: dropped on purpose.
- **"First release" table mode, "later" tags, the prototype switch**: they belong to an earlier stage or to the prototype only.
- **CDN fonts and icons**: the files must be self-contained, so they use inline SVG icons and the system sans font.

From the Prompt editor prototype:

- **Inbox simulation panel with per-Job reports**: the Starred view and the Inbox-like Preview mode replace it.
- **"Provide synthetic Profile" checkbox**: Previews read the real selected Profile.
- **Previewing drafts, live threshold changes on previews, and "Outdated preview" tracking**: a Preview needs a saved Prompt, so the button stays disabled until you save.
- **Prompt headings in Preview results**: the Inbox-like mode has none, as the glossary asks. The Detailed mode keeps them because it is a debug view.

## Kept

- **Shell**: the 220 px sidebar with Triage and Tuning groups and counts, the orange rule, inset panel titles, and the monospace UI on paper.
- **List rows**: Final Score with a thin bar on the left, an unread dot and bold title, and triage actions on the right.
- **Job detail**: the breadcrumb title, the primary "Open original posting" button, Previous and Next, the Judgment panel at the top, then the description and facts side by side.
- **Description text**: set in a sans face. Long postings in monospace were tiring to read.
- **Stale styling**: dimmed and dashed, on the score and on each answer.
- **Toast**: dark and floating, with Undo, and without the tabs.
- **Prompt editor**: the library register, Title and Summary, Save and Discard, Use in Inbox, the context template with Job and Profile pills and Markdown editing, and the collapsible Question list with its Advanced threshold slider. Also the "Ready to try" state, and the Expanded context and Raw JEV answers disclosures, now in the Detailed mode only.

## Added in `now` (today's features, redesigned)

- **Answers as tags in every list**: a yes is a green check, a no is a muted cross, and a deal breaker is red. A Single choice answer shows its label and option, and a Rating shows a bar with a 0–100 value. The full level text and probability are in the tooltip. Tags replace the "Answered 2" summary, which said nothing, and the Starred view's long line list.
- **Two Judgment view modes**: **Inbox-like** shows the same tags as the row. **Detailed** is the debug view, with every Question's Prompt, type, result, Yes / No probability against its threshold, Single choice probabilities, and Rating level distribution with score, normalized value and confidence, plus each Prompt's state, evaluation time and model. The toggle is on Job detail and on Preview results, and both share one remembered choice. (I read the brief as "both"; tell me if you want only one.)
- **Preview Inbox-like mode**: renders the actual Inbox row. With one Prompt, only that Prompt's answers appear; with "Preview all Prompts in use", the full row.
- **Row meta**: company, remote and location, posted date, and the posting's host instead of its full URL.
- **Quieter rows**: row actions stay borderless until the row is hovered.
- **Job detail extras**: a "4 of 13" position next to Previous and Next, and a Triage fact (Read, Starred, Archived).
- **Question rows in the editor**: the display name in bold, the full Question below it, and the type, rule, threshold or level count. The library shows how many Questions each Prompt has, and its "Inbox" tag now reads "In use".
- **Runs page**: a server-diagnosis dashboard. A stat strip, then one row per Run with start, duration, scope, JEV calls, reused, errors, Not fetched and Invalid, input and output tokens, and estimated cost. A row expands to start and end to the millisecond, total, average and slowest call time, average input tokens, failures, and a per-call log.
- **Run report**: links to the Runs page.

## Added in `full` (MVP)

1. **Click an answer tag to filter, plus a title or company search**: filters stack as chips you can remove. This is the cheapest way to triage 2,400 Jobs by facts the Judge has already extracted.
2. **"Show in list rows" per Question**: keeps rows at two lines of tags when three Prompts are in use. The Job page always shows every answer.
3. **Close-call marker (≈)**: marks a Yes / No answer within 0.10 of its threshold, so you can see which answers a Threshold change would flip.
4. **Threshold effect**: while you drag the slider, it counts yes, no and close calls on the Starred Jobs. It reads saved answers, so it needs no JEV call.
5. **Run scope with an estimate**: choose Starred Jobs, a Sample of N, or every incomplete Inbox Job. Before you confirm, you see the JEV calls, reused answers, input tokens, cost and time. Today nothing ranks the other ~2,400 Jobs; the estimate shows that judging them all costs about $0.93, takes about 34 minutes and makes 9,660 calls, Preflight included. Sample is a glossary term.
6. **Applied flag and view**: separates "I acted on it" from the Starred tuning set, and Applied Jobs leave the Inbox. This is the one new state. Cut it if you don't want it.
7. **Reorder Rating levels (#34)**: with a note that it makes the Prompt's Judgments Stale.
8. **Copy or move a Question to another Prompt (#35)**.
9. **Profile editor with versions (#19)**: a Markdown editor with a live preview of what `<Profile>` sends, and "Save as new version". It also says which Prompts in use read the Profile and how many Starred Jobs would turn Stale.
10. **Candidate Preferences (#33)**: a second tab on the Profile page and a `<CandidatePreferences>` pill in context templates.
11. **JEV Preflight (#31)**: runs before Judgment. A failure makes the Job Invalid with its reason, so no new state is needed. Job facts show the Preflight score, and Runs count Preflight calls.
12. **JEV errors and 429 (#32)**: the last error stays on the Job and shows in its row and Judgment panel. A Run notes its 429 back-off and offers "Retry failed calls".
13. **Previews on the Runs page**: a Runs / Previews / All switch. Previews spend tokens too.
14. **Judgment history in the Detailed view**: every Judgment row for the Job, with time, Prompt, digest, tokens, and whether the row is the one shown.

## Suggested Questions

The first five form the "Role shape" Prompt in `full`. I ran them for real on 6 Starred Jobs, and their answers appear in the prototype.

| Question (display name) | Type | Options | Why |
|---|---|---|---|
| Role focus | Single choice | Frontend-heavy, Balanced full stack, Backend-heavy, Infrastructure or platform, Data or ML, People management | The most useful filter tag. Real answers split 3 / 1 / 1 / 1 across 6 Jobs. One "Full Stack Engineer" came back as "Infrastructure or platform", which is worth a look in the Detailed view. |
| Main language | Single choice | TypeScript or JavaScript, Python, Java or Kotlin, Go, C# or .NET, Ruby, Other, Not stated | A filter tag. Answers were confident (5 of 6 at 1.00): TypeScript or JavaScript ×2, Python ×2, Go, and one Not stated. |
| Hires abroad | Yes / No | | Feeds Eligible: does the company hire outside its home country (EOR or contractors)? Two of 6 came back yes, one as a close call. |
| Builds with LLMs | Yes / No | | Matches the AI-agent experience a Profile might lead with, and is a good filter tag. |
| Time zone | Single choice | Americas, Europe or EMEA, Asia-Pacific, Any or async, Not stated | 5 of 6 answers were "Not stated". It is hidden from list rows in `full`. I'd drop it or fold it into Hires abroad. |
| Pay fit | Rating | Below my range, Not stated and likely below, Not stated and likely in range, In or above my range | Replaces "$100k~200k?", which hard-codes the amount in the Question text. It reads `<CandidatePreferences>` (#33), so the number lives in one place. Not run. |
| Posting is live | Yes / No | | "Does the page read as an open job posting, not an error, closed or expired page?" This is the Preflight Question (#31). Not run. |
| Employment type | Single choice | Employee through an employer of record, Contractor, Local employee only, Not stated | A sharper version of Hires abroad, for Eligible. Not run. |

Observation from the real answers: one posting's own URL names the home country as remote-eligible, yet "Home country allowed?" came back no (0.04), because JEV reads only the description and the description never names the country. The Detailed view makes this kind of case easy to spot.

## Data and mocks

- **Jobs**: 29 of the 2,426 Inbox Jobs (12 judged, 14 Not judged, 3 Not fetched), with full descriptions and facts. On the copy I Starred 8 more Jobs, for 13 in all. Two Not judged Jobs are pre-Archived so the Archived view has something in it.
- **Denylist**: the repo's denylist blocks the maintainer's home country. The Prompt now says "Home country allowed?", Job text says "[home country]", and the one Job whose URL contains it is left out.
- **Stale example**: Allstate's "Match job and candidates" Judgment shows an older real row, from before the salary Question existed, so it reads "not asked in this version".
- **Runs are mocks shaped by real rows**: Runs are not persisted today; only Judgment rows (answers, tokens, `evaluated_at`) are. In `now`:
  - **Run #3** is a real Run on my copy, timed by the client (3.31 s, 16 calls, 10 reused). Its call log comes from its 16 rows.
  - **Run #2** is rebuilt from 8 rows written within 1.6 s, with estimated start and end.
  - **Run #1** is invented to show failures (429, timeout, invalid answers), Not fetched and Invalid.

  `full` also lists every Preview, rebuilt from rows, with an assumed 230 ms duration.
- **`full` only**: one Job marked Applied, one JEV error on a Job, Preflight scores, one Job made Invalid by Preflight, Profile versions, the Candidate Preferences text, and the reports for Sample and whole-Inbox Runs.
- **Profile**: synthetic. The real Profile stays out of git.
- **Clicks in the prototypes**: Star, Read, Archive with Undo, Applied, filters, Prompt edits and Saves (including Threshold and Deal breaker, which re-rank the lists), Previews and Runs all change memory only. A Preview answers from the saved answers and makes no call.

## JEV calls used: 22 of 30

All 22 were made on the private data copy:

- 16 in one Run on all Starred Jobs (the 8 newly Starred Jobs × 2 Prompts in use; 10 answers reused).
- 6 Previews of the suggested "Role shape" Prompt.

Together they used 54,120 input and 3,817 output tokens, about $0.0023 at $0.042 per 1M input tokens.
