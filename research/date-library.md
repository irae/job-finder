# Date library for Job Finder (#40)

Research done on 2026-11-28 against `main` at `d2dad1b`, using Node v26.13.0 (V8 14.6) locally. The candidate packages were installed in a scratch directory outside the repo: luxon 3.7.2, date-fns 4.4.0 with @date-fns/utc 2.1.1, dayjs 1.11.23, temporal-polyfill 1.0.8 and @js-temporal/polyfill 0.5.1. Docker was not run. No app code changed.

## Recommendation

**Use no date library.** Keep `Date.parse` for `Retry-After` and `Intl.DateTimeFormat` for display. Of the candidates, only `Date.parse` keeps today's accepted HTTP-date input exactly. Every candidate matched today's UI output, but each adds 4–45 KB gzip to the client for no gain. When a server date helper next has to change, use native Temporal (it ships in Node 26, with no npm dependency). It needs TypeScript 6 or later first (see "Temporal").

- **Migrate now (no library):** in `ui/JudgmentPage.vue`, replace the local formatters `libraryDate` and `longDate` (lines 79–80, used on 456–457) with `shortDate` and `fmtDate` from `ui/format.ts`. Their `Intl.DateTimeFormat` options are identical, so the output stays the same.
- **Migrate after a TypeScript ≥ 6 upgrade (native Temporal):** in `src/judgment/job-metadata.ts`, `date()` (line 27) checks a calendar day by round-tripping `Date.parse(day + 'T00:00:00Z')` through `toISOString()`. `Temporal.PlainDate.from(day, { overflow: 'reject' })` gives the same result on all 1,120,000 checked `YYYY-MM-DD` strings (years 0000–9999, months 00–13, days 00/01/28/29/30/31/32/99), with no differences.
- **Leave alone:** everything else in the inventory below, including `retryAfter` in `src/judgment/jev.ts` (as #40 asks) and `refreshAfter` in `src/jobpages/fetch.ts`.

## Inventory

### Parsing

| Helper | What it accepts | Verdict |
| --- | --- | --- |
| `retryAfter` in `src/judgment/jev.ts:14` | `Retry-After` for JEV 429s. Accepts `^\d+$` seconds, or a string that matches one of two regexes (an IMF-fixdate/RFC 850-like shape ending in ` GMT`, or an asctime shape), then calls `Date.parse`. A past date gives `0`, anything else gives `null`. | Leave alone |
| `refreshAfter` in `src/jobpages/fetch.ts:137` | `Retry-After` for Job Page 429s. Accepts `^\d+$` seconds, or **any** string that `Date.parse` accepts. A value that isn't positive falls back to 1 h; the result is capped at 24 h and returned as ISO. | Leave alone |
| `date()` in `src/judgment/job-metadata.ts:27` | Intake `postedAt` for Job Metadata. A regex allows `YYYY-MM-DD` with an optional time and offset. The calendar day is kept as written (no UTC conversion), and impossible days are rejected by a `Date` round trip. | Temporal later |
| SQL `postedAt` in `src/store/jobs.ts:53–60` | Intake `postedAt` for the Inbox and its sort. Uses SQLite `date()`/`strftime('%Y-%m-%dT%H:%M:%fZ', posted)`, which converts to UTC ISO. | Leave alone (SQL) |
| `duration` in `src/store/runs.ts:60` | Run/session elapsed ms from two app-generated ISO strings. | Leave alone |
| `verifyToken` in `src/agent/hub.ts:237` | `Date.parse` of the app-generated `expiresAt` ISO string. | Leave alone |
| `retrySeconds` in `ui/RunsPage.vue:132` | Seconds until `waitingRetry.retryAt`, an app-generated ISO string. | Leave alone |
| `plan` in `src/store/job-pages.ts:61` | Compares `refresh_after > now` as strings. This is correct because both sides come from `toISOString()`. | Leave alone |

### Formatting

| Helper | Output | Verdict |
| --- | --- | --- |
| `fmtDate`, `shortDate`, `fmtUtcTimestamp` in `ui/format.ts:3–5, 36–38` | `Intl.DateTimeFormat('en', …, timeZone: 'UTC')`, e.g. `Nov 28, 2026`, `Jan 5`, `Nov 28, 2026 01:40:27 UTC` | Leave alone |
| `libraryDate`, `longDate` in `ui/JudgmentPage.vue:79–80` | Duplicates of `shortFormat`/`dateFormat` in `ui/format.ts` | Migrate to `ui/format.ts` |
| `duration` in `ui/RunsPage.vue:116` | `42s`, `3m 5s`, `1h 2m`, plus the ETA | Leave alone. `Intl.DurationFormat` and the libraries produce different text |
| Timestamps: 30 `toISOString()` calls in 9 files under `src/` (`judgments.ts`, `jobs.ts`, `runs.ts`, `runner.ts`, `hub.ts`, `backfill.ts`, `fetch.ts`, `job-metadata.ts`, `routes/agent.ts`) | `new Date(…).toISOString()`, which is the stored and API wire format | Leave alone |
| `rawFileName` in `store/job-pages.ts:35`, Apply Proof file names in `store/jobs.ts:86` | ISO with `[:.]` replaced by `-` | Leave alone |

## Requirement: preserve today's input and output

### HTTP-date (`Retry-After`)

RFC 9110 defines three HTTP-date forms (IMF-fixdate, obsolete RFC 850 and asctime). A recipient "MUST accept all three", all three are UTC, and a two-digit RFC 850 year more than 50 years in the future means the most recent matching past year ([RFC 9110 §5.6.7](https://www.rfc-editor.org/rfc/rfc9110#section-5.6.7)). `Retry-After` is `HTTP-date / delay-seconds` ([§10.2.3](https://www.rfc-editor.org/rfc/rfc9110#section-10.2.3)).

ECMAScript requires `Date.parse(x.toUTCString())` to round-trip, and `toUTCString()` produces IMF-fixdate. Any other non-ISO string is "implementation-defined" ([ECMA-262 §21.4.3.2](https://tc39.es/ecma262/#sec-date.parse)). The IMF-fixdate path is therefore guaranteed by the spec. The obsolete forms depend on V8, but the Dockerfile pins it (`node:26-trixie-slim`).

Run under `TZ=America/Sao_Paulo`, each column shows the UTC instant or "invalid":

| Input | `Date.parse` (today) | Luxon `fromHTTP` | date-fns `parse` IMF pattern | Day.js `dayjs()` | Day.js strict UTC IMF |
| --- | --- | --- | --- | --- | --- |
| `Thu, 01 Jan 2026 00:10:00 GMT` | 00:10Z | 00:10Z | **03:10Z (local)** | 00:10Z | 00:10Z |
| `Fri, 01 Jan 2026 00:10:00 GMT` (wrong weekday) | 00:10Z | invalid | 03:10Z | 00:10Z | invalid |
| `Thursday, 01-Jan-26 00:10:00 GMT` | 2026 | 2026 | invalid | 2026 | invalid |
| `Thursday, 01-Jan-55 00:10:00 GMT` | **1955** | invalid (reads 2055) | invalid | 1955 | invalid |
| `Thu Jan  1 00:10:00 2026` (asctime) | **03:10Z (local)** | 00:10Z | invalid | 03:10Z | invalid |
| `Thu, 01 Jan 26 00:10:00 GMT` | 2026 | invalid | year 0026 | 2026 | invalid |
| `Xyz, 01 Jan 2026 00:10:00 GMT` | 00:10Z | invalid | invalid | 00:10Z | invalid |
| `Thu, 30 Feb 2026 00:10:00 GMT` | Mar 2 (rolls over) | invalid | invalid | Mar 2 | invalid |
| `Thu, 01 Jan 2026 24:00:00 GMT` | Jan 2 00:00Z | invalid | invalid | Jan 2 | invalid |
| `2026-01-01T00:10:00Z` | 00:10Z | invalid | invalid | 00:10Z | invalid |
| `Jan 2, 2026` | 03:00Z (local) | invalid | invalid | 03:00Z | invalid |

Findings:

- **Date.parse** stays the reference: every candidate other than plain `dayjs()` changes which inputs count as valid. Day.js core passes any non-ISO string to `new Date(string)` ([`parseDate` in dayjs/esm/index.js](https://github.com/iamkun/dayjs/blob/dev/src/index.js)), so it adds nothing here.
- **Luxon** is the only candidate with a real HTTP-date parser. `DateTime.fromHTTP` matches the three RFC regexes exactly, in UTC. It validates the weekday ("mismatched weekday") and resolves two-digit years with `twoDigitCutoffYear = 60` rather than RFC 9110's sliding 50-year rule (`luxon/src/impl/regexParser.js`, `impl/util.js` `untruncateYear`, `settings.js`). Adopting it would change the accepted input. It would fix the asctime-local quirk below, but it would also start rejecting values that the `jev.ts` regexes accept today.
- **date-fns** has no HTTP-date parser. A format-string `parse` uses local time unless you add `@date-fns/utc`, rejects the obsolete forms unless you add more patterns, and read `yyyy` as year 0026 for a two-digit input.
- **Temporal** parses only RFC 9557/ISO strings. `Temporal.Instant.from('Thu, 01 Jan 2026 00:10:00 GMT')` throws `RangeError`, so it cannot replace either `Retry-After` parser.

### Display (`ui/format.ts`)

The three formatters were rebuilt with each candidate, using `MMM d, yyyy`/`MMM d`/`HH:mm:ss` in UTC for date-fns and Day.js, `DATE_MED` in the `utc` zone for Luxon, and `Instant#toLocaleString` with the same `Intl` options for Temporal. They ran on 7 inputs (including `null`, a leap day and `…59.999Z`) under a non-UTC TZ. The output had **0 differences** from today's. None of the libraries changes the output, and none simplifies code that is already three `Intl.DateTimeFormat` calls.

## Bundle size for the Vue client

Today's client is `index-*.js` at 300.71 kB minified / 113.39 kB gzip (`npm run build`). The numbers below are a minified rolldown bundle of the three `ui/format.ts` formatters per candidate, compressed with `gzip -9`:

| Candidate | Minified | Gzip | Approx. added to the client (gzip) |
| --- | --- | --- | --- |
| No library (`Intl`) | 0.4 KB | 0.25 KB | 0 |
| Day.js + `utc` plugin | 10.3 KB | 4.1 KB | +3.6% |
| date-fns + `@date-fns/utc` | 20.6 KB | 5.9 KB | +5.2% |
| temporal-polyfill | 57.3 KB | 18.7 KB | +16.5% |
| Luxon | 70.8 KB | 21.9 KB | +19.3% |
| @js-temporal/polyfill | 160.4 KB | 45.4 KB | +40% |

Native Temporal in browsers: Chrome/Edge 144, Firefox 139 and Safari 27.3 ([MDN browser-compat-data 8.1.11](https://github.com/mdn/browser-compat-data/blob/main/javascript/builtins/Temporal/Temporal.json), `javascript.builtins.Temporal`). Relying on it in the client would drop browsers older than those, and the client has no date need that `Intl` doesn't already cover.

## Temporal on the server

[Node.js 26.0.0](https://github.com/nodejs/node/blob/main/doc/changelogs/CHANGELOG_V26.md#2026-05-05-version-2600-current-rafaelgss) shipped with "the Temporal API enabled by default" ([nodejs/node#61806](https://github.com/nodejs/node/pull/61806)), and the Dockerfile uses `node:26-trixie-slim`. Locally, `typeof Temporal` is `object` with no flags. It wasn't checked inside the image, because Docker isn't run without being asked. It costs 0 bytes and needs no new dependency.

Type support is the catch. The repo has TypeScript 5.9.3, which has no Temporal lib (`tsc` reports `Cannot find name 'Temporal'`). `@types/node` notes "replace with Temporal builtins once @types/node no longer supports TS <6.0" (`fs.d.ts:52`). TypeScript 6.0.3 ships `lib/lib.esnext.temporal.d.ts`. So the `date()` migration should wait for a TypeScript 6+ upgrade (and `lib` including `esnext.temporal`), or stay as it is.

## Docker production impact

The build stage runs `npm prune --omit=dev` and the runtime stage copies all of `node_modules`. Anything in `dependencies` therefore ships in the image, and the repo keeps client-only packages there (`vue`, `vue-router`). The production dependency tree is about 57 MB today. Unpacked install sizes:

| Candidate | Unpacked in `node_modules` |
| --- | --- |
| No library / native Temporal | 0 |
| temporal-polyfill (+ temporal-spec, temporal-utils) | 1.4 MB |
| Day.js | 2.0 MB |
| @js-temporal/polyfill (+ jsbi) | 3.6 MB |
| Luxon | 4.5 MB |
| date-fns (+ @date-fns/utc) | 27 MB |

A client-only library could go in `devDependencies` (Vite bundles it and `prune` drops it), but that breaks the current convention. A server-side library has to go in `dependencies`.

## Pre-existing quirks (recorded, not to fix under #40)

These are today's behaviour, and "preserve exactly" keeps them. Each could become its own follow-up issue if the maintainer wants:

- **asctime is parsed as local time.** V8 reads `Thu Jan  1 00:10:00 2026` in the process TZ, but RFC 9110 says UTC. It is harmless when the container runs in UTC (the image sets no `TZ`; not verified in Docker), and off by the UTC offset in a non-UTC dev shell.
- **Two-digit years 50–99 → 19xx** in V8, where RFC 9110's rule would give 2050–2076 today. A `Retry-After` in the past turns into `0` (in `jev.ts`) or the 1 h default (in `refreshAfter`), so the only effect is an earlier retry.
- **Wrong weekdays, Feb 30 and `24:00:00` are accepted** and roll over.
- **`refreshAfter` is looser than `jev.ts`.** Because it calls `Date.parse` on anything, it accepts ISO strings and loose forms like `Jan 2, 2027` (read as local time). The two `Retry-After` parsers disagree.
- **`postedAt` has two validators that disagree.** `2024-02-29 22:30:00.123-05:00` appears in the Inbox as `Mar 1, 2024` (SQLite converts to UTC) and in Job Metadata as `2024-02-29` (calendar day kept). SQLite rejects ` 2026-01-03 ` (padding) and accepts `2026-01-03T24:00`. `date()` does the opposite on both.

## Method

- Inventory: `rg` for `Date`, `Date.parse`, `toISOString`, `Intl`, `toLocale*`, `strftime`/`date(` and `Temporal` across `src/` and `ui/`, followed by reading each hit and its tests (`test/unit/judgment/jev.test.ts`, `test/unit/jobpages/fetch.test.ts`, `test/unit/judgment/job-metadata.test.ts`, `test/functional/jobs.test.ts`).
- Parser and formatter comparisons: scratch scripts run with Node 26.13.0 under `TZ=America/Sao_Paulo`. The SQLite comparison used `node:sqlite` with the exact `src/store/jobs.ts` expression.
- Bundle sizes: the repo's `rolldown --minify --platform browser --format esm`, then `gzip -9`. Install sizes: `du -sh` of a fresh `npm install`.
