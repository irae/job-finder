# Job Page description extraction

**Start with deterministic extraction from the cache.** On the Job Page cache inspected for this research, a static prototype found plausible employer descriptions for **270/347 Jobs (77.8%)**, or **270/335 readable successful responses (80.6%)**. Those are candidate yields, not independently verified full-description recall. The 90% target was not met on either denominator. The largest gap is not text selection: 41 successful responses are Workday redirect envelopes with no posting body. Even perfect extraction from every other HTTP 200 would yield only 294/335 (87.8%) on the cache-only readable-success denominator. Address that acquisition gap before paying tokens to look at better-rendered versions of the same incomplete bytes.

## Cache inventory

One row per Job URL, left joined to the cache using `jobs.url`, not deduplicated by employer, final URL, or body. There were 347 cached rows for 347 Jobs, no uncached Jobs or deferrals, 335 HTTP 200s and 12 HTTP failures. The stored body and final host are what the extractor sees; the fetcher can replace a Job URL with a posting API ([`fetch.ts`](../src/jobpages/fetch.ts)). MIME is normalized before `;`. A readable success here is a 2xx with a non-empty parseable HTML body or a decodable JSON object; no 2xx was excluded. This deliberately includes shells, non-posting HTML and JSON redirects. No cached screenshot, PDF, or image response appeared.

| Final host or public host family | Format | 200 | 403 | 404 |
|---|---|---:|---:|---:|
| `jobs.ashbyhq.com` | HTML | 189 | 0 | 5 |
| `boards-api.greenhouse.io` | JSON | 41 | 0 | 3 |
| `*.myworkdayjobs.com` | JSON | 40 | 0 | 0 |
| `*.myworkdaysite.com` | JSON | 1 | 0 | 0 |
| `*.breezy.hr` | HTML | 8 | 0 | 0 |
| `www.workatastartup.com` | HTML | 6 | 0 | 0 |
| `apply.workable.com` | HTML | 5 | 0 | 0 |
| `ats.rippling.com` | HTML | 4 | 0 | 0 |
| `api.lever.co` | JSON | 4 | 0 | 0 |
| `wellfound.com` | HTML | 3 | 0 | 0 |
| `job-boards.eu.greenhouse.io` | HTML | 2 | 0 | 0 |
| `jobs.jobvite.com` | HTML | 2 | 0 | 0 |
| `*.oraclecloud.com` | HTML | 2 | 0 | 0 |
| `api.smartrecruiters.com` | JSON | 1 | 0 | 0 |
| Other (individual hosts withheld) | HTML | 27 | 3 | 1 |
| **Total (61 distinct final hosts)** | 248 HTML + 87 JSON on 200 | **335** | **3** | **9** |

## Real-cache comparison and validation

The [read-only census](description-audit.py) tests the techniques on the same stored bytes. It does not execute scripts or make requests. It samples within final-host-family × method/outcome strata among readable successes: 81 records across 20 strata, up to eight per stratum, chosen by lowest salted SHA-256 of the Job URL, with all smaller strata included. The review uses local structural evidence: normalized text against a parallel field or visible subtree where one exists, scope of the source field, role-section signals, and a deliberately short list of shell/navigation phrases. Only numeric summaries and family/outcome labels leave the probe. This is structural validation, not a blind human read of raw postings; a positive phrase match is not a full-description check. The census reports placement by first passing method, not sums of overlapping techniques.

| Static method | First passing | Evidence and caveats |
|---|---:|---|
| ATS JSON | 46 | Greenhouse `content` (41), Lever combined `description` plus the separate lists, optional salary prose and closing (4), SmartRecruiters ordered text sections (1). The eight sampled Greenhouse candidates had 3–6 distinct role-term hits and none matched the navigation phrase list. All four Lever combined description fields matched their plain counterpart ignoring whitespace, before appending separate sections. The SmartRecruiters row exposed separate company, role, qualifications and additional-information text; video URLs are not description prose. No independent live-render reference for these APIs. |
| `JobPosting` JSON-LD | 205 | 189 Ashby, 8 Breezy, 3 Wellfound, 1 Jobvite, 4 other. All 189 Ashby candidates exactly matched normalized `window.__appData.posting.descriptionHtml` parsed as data without executing script. All eight Breezy matches equalled the targeted visible description after normalization. Jobvite's candidate matched a substring of the visible description region (6,890 vs 7,420 normalized chars); one other JSON-LD candidate was also shorter than and contained in its visible candidate. Those two differences could be omissions or extra visible chrome; the probe does not certify them as complete. |
| Other embedded JSON | 9 | Six YC `data-page` postings; scoped to the job description and separately authored interview-process prose, not neighboring Jobs or founder/company objects. Three Rippling Next.js states; each candidate was contained in the larger visible semantic region, which added 85–101 normalized chars. A fourth Rippling response had board context but no per-Job description in the sampled state. |
| Targeted static DOM | 9 | Description-specific CSS selectors with role-section evidence, including two EU Greenhouse HTML results and one Jobvite. One metadata candidate was only 97 chars while its selected visible region was 2,379 chars. A parser fallback matters even on pages with structured metadata. |
| Generic semantic DOM | 1 | A single outer `main`, `[role=main]`, or `article` with role prose after chrome removal. Three more qualifying semantic regions in Rippling and one in the tail already had structured candidates. A 3,813-character residual candidate cleared the heuristic but has no independent completeness reference. |

The [Greenhouse API](https://developers.greenhouse.io/job-board.html#retrieve-a-job) documents escaped HTML in `content`; the [Lever API](https://github.com/lever/postings-api#json-format-details) documents that `description` is opening + body, not necessarily the list sections or additional/compensation copy. [Schema.org](https://schema.org/JobPosting) defines the type; [Google's JobPosting guide](https://developers.google.com/search/docs/appearance/structured-data/job-posting#description) asks publishers for the full HTML description, but that is not evidence that any one publisher supplies it. Ashby's app state corroborates the same publisher field, not an independent live source. Keep authored sections verbatim, including employer boilerplate inside the description boundary; exclude site navigation, related listings, login/apply forms and tracking UI. Do not extract titles, location or pay into new fields as part of this work.

[Cheerio](https://cheerio.js.org/docs/intro) is a reasonable Node implementation for these static operations. The measured prototype uses Beautiful Soup/lxml for CSS selection and payload inspection, not Cheerio; neither executes page JavaScript in this use. A [Readability](https://github.com/mozilla/readability) article extractor is another static fallback, but its article suitability check explicitly permits false positives and negatives, and job pages can have requirements and benefits in sibling nodes that should not be dropped. It was not benchmarked; the one measurement here is a bounded semantic-container fallback, not Readability's expected yield. A plain body dump is not a meaningful precision baseline.

### Coverage and remainder

| Cumulative method | All Jobs (347) | Readable 2xx (335) | 2xx excluding only 41 verified redirect envelopes (294) |
|---|---:|---:|---:|
| Typed structured data (46 + 205 + 9) | 260 (74.9%) | 260 (77.6%) | 260 (88.4%) |
| + targeted DOM and semantic fallback (+10) | **270 (77.8%)** | **270 (80.6%)** | **270 (91.8%)** |

The last column answers a narrower diagnostic question; it still includes HTML shells and must not be quoted as all-cache success. The first 189 Ashby matches dominate the census; its host mix is not a forecast of future Jobs. Repeated templates and syndicated Jobs are not independent observations. The ≥250-char gate and English role signals are triage aids only (one corroborated Breezy posting had zero English signal matches); incomplete text can pass, and short or other-language descriptions can fail. The seven structured candidates outside the big corroborated or typed groups (3 Wellfound, 4 other), Jobvite's uncertain boundary, and the selector/semantic tail in particular need review before treating candidate coverage as production acceptance. There is no measured precision or completeness confidence interval.

- **12 unavailable HTTP responses:** 9×404, 3×403. Do not extract error-page text. Report fetch outcome, not extraction failure.
- **41 Workday redirect envelopes:** all contained only `widget: redirect`, `url` and `externalSpa: true`. The URL is an acquisition lead, not posting prose. Neither OCR nor an extraction model can recover that missing source from these bytes.
- **23 unresolved readable HTML responses:** 14 empty after static chrome/script removal with external script references (5 Workable, 2 Oracle-hosted, 7 other); 5 had role-term evidence somewhere in body text but no accepted scoped candidate; 4 were inconclusive. A shell is not proof the live page is recoverable, and the five body hits may be related-job cards or shell text. None of the 23 had a `canvas`, `object`, or `embed` tag in the static snapshot. No observed cache gap justified OCR over DOM.

## Recommended escalation

1. **Cached structured data → targeted DOM → guarded semantic container (one static pass).** Implement first: small effort, no model tokens, measured **+270 candidates** (260 structured, 10 fallback). Prefer exact posting fields, then one unambiguous description block. Validate posting identity against the requested/redirected Job, unique posting scope, preservation of authored paragraphs/lists/section order, and absence of application chrome or obvious truncation. If plausible sources differ materially, prefer the corroborated more complete scope or return `ambiguous`; never silently join descriptions from several postings. Retain provenance and reject error, repeated summary/meta-only, and board/search pages. Lock the rules with synthetic fixtures before validating a held-out sample by host and method; review low-confidence accepts as well as misses.
2. **Deterministic acquisition and rendered DOM, only for recoverable misses.** Medium effort and zero model tokens. Prioritize one Workday family: test the redirect target and a supported posting response first; render only where text truly needs JS. Use a disposable unauthenticated browser, bounded time, redirects, bytes and actions; keep per-request destination controls comparable to the existing guarded fetcher, and block private resources and needless asset types. Wait on a stable posting locator or matching posting response, not an arbitrary sleep; extract the same scoped authored blocks and reapply tier 1's checks. Stop on login/challenge, closed listing, unresolved identity or timeout rather than clicking through. [Playwright locators](https://playwright.dev/docs/locators) provide retryable rules; [network routing](https://playwright.dev/docs/network) supports isolated fixture responses and request controls, not by itself a substitute for egress isolation. **Real incremental coverage unknown**; no real URLs were revisited or replayed in a browser. Workday gives 41 candidates for an acquisition study, not 41 recoveries. From 270, reaching ≥90% would need +32 on readable 2xx or +43 on all Jobs; even recovering all Workday rows would need two more successes for the all-Job target.
3. **Optional bounded model-assisted selection from already acquired text; defer.** Small integration, ongoing audit/privacy/usage cost, no measured lift. Only for residual ambiguous pages with permitted sanitized posting-only text that already contains the description, not missing bytes or access blocks. Ask for verbatim spans or block IDs, check exact round-trip to source plus section coverage, and never accept reconstructed prose or page instructions. Stop after one attempt; do not send cached HTML, provider setup, or personal/private material. Keep a terminal bucket with reasons (`unavailable`, `no posting body`, `ambiguous/incomplete`, `unsupported format`, `render failed`); it is a valid result, not a trigger for an unbounded retry.

**Browser and OCR check.** With a synthetic fixture, static parsing found no posting text. A fixed `playwright-cli` locator/evaluation recovered the JS-populated DOM description with neither nav nor canvas pixels. A screenshot with local Tesseract English OCR recovered both expected canvas lines, but also read the navigational text, showing why you'd crop to a proven image-only posting region and score against a transcript before enabling it. OCR would be medium effort (capture, crop, language, layout and verification), zero model tokens for local Tesseract, no demonstrated lift here. [Tesseract's manual](https://tesseract-ocr.github.io/tessdoc/) documents the local image-to-text CLI and language support. No hosted OCR was used or priced. An offline replay cannot fetch the absent assets/data from the identified shells; synthetic rendering and OCR results establish mechanisms, not current real-cache coverage.

### Model cost accounting (not trialed)

| Possible experiment | Input tokens | Output tokens | Disposition |
|---|---|---|---|
| LLM driving `playwright-cli` (choose navigation/actions, read tool results) | Unknown. Example budget only: 3 calls × (1,000 fixed context + 1,500 accumulated observations/history on average) ≈ 7,500 input tokens before screenshots or large snapshots. | Unknown. Example: 3 × 250 action/reasoning budget ≈ 750; actual telemetry may count hidden reasoning separately. | Not recommended as a tier. A fixed browser recipe was enough for the synthetic case; using a CLI does not make a deterministic run an LLM run. |
| LLM selecting text from an existing sanitized DOM/text excerpt, without browser tools | Unknown. Example: 6,000 English chars ÷ 4 + 500 prompt ≈ 2,000 input tokens; markup, language, tokenizer and instructions change the ratio. | Unknown. Example: cap at 250 for block IDs; copying a 6,000-char description might use ~1,500 instead. | Only optional tier 3. Do not double-count a navigation model's tool snapshots as extraction-only input. |

These are planning scenarios, not token measurements or subscription quotes. No extraction or browser-driving model was called and there were no separately billed trials or purchases. If later trialed, use only synthetic/sanitized public posting-only inputs on a confirmed included plan. Run two separate sessions and sum actual provider-reported input and output by stage, retaining cached/reasoning/image counters separately where exposed. Report unavailable counters, quotas and monetary cost as unknown instead of inferring them from a subscription fee.

## Reproduce

Run with Python 3, `beautifulsoup4` and `lxml` (observed Python 3.14.8, SQLite 3.54.0, Beautiful Soup 4.15.0, lxml 6.1.3). Run the two synthetic checks without any real database:

```sh
python research/description-audit-check.py
bash research/description-render-check.sh   # needs playwright-cli, browser, tesseract and eng data
```

The second check starts only a temporary loopback server on an ephemeral port, serving the synthetic fixture with a restrictive CSP; it closes the browser and stops the server on exit. Both checks use a temporary isolated `JOB_FINDER_DATA_DIR`. For the real inventory, pass a quiescent SQLite database holding the Job Page cache explicitly; the script refuses SQLite sidecars, opens `mode=ro`, sets `query_only`, and uses a read transaction. It does not start the app, run migrations, refresh or backfill. No cached bodies are written out. The main database checksum matched before and after the final audit run. Keep even the numeric per-sample diagnostics local unless reviewed for disclosure.

```sh
python research/description-audit.py /absolute/path/to/jobs.sqlite
```
