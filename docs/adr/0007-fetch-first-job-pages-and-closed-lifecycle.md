# Fetch-first Job Pages and a separate Closed lifecycle

We fetch the **Job Page** before running **Description Check** on **Intake**, prefer the **Job Page** over the **Intake description** whenever both exist, and model **Closed** as a distinct state with its own close reason and fetch cap (`maxClosedFetches`, default `3`, in app config). Detecting closed openings relies first on HTTP status (`404`/`410`), ATS API signals, and programmatic closed-page heuristics, calling JEV only as a last resort when normalized text meaningfully changes — biased against re-evaluating minor spelling or word-count edits unless changed words match the **Candidate**'s **Profile** or **Candidate Preferences**.

## Considered Options

- **Keep Intake-first precedence and add a separate refresh path**: Leaves new Jobs without a cached Job Page until a later Refresh Run, forces separate code paths for Intake-described vs Page-described Jobs, and risks spending JEV calls checking Intake descriptions on already-closed or outdated postings.
- **Reuse `Invalid` or `Apply Blocker` for closed openings**: `Invalid` discards the Job's Description and hides it from Starred and Applied, losing history; `Apply Blocker` is specific to Browser Agent application attempts and always archives the Job. Keeping **Closed** separate preserves Description, Judgments, and analytical close reasons across both Refresh Runs and Browser Agent reports.
- **Fetch legacy rows inside a startup SQLite migration**: Would block app startup on hundreds of live HTTP requests and break offline environments. Instead, the SQLite migration stays pure SQL (migrating existing `job-not-found` and `job-unavailable` Apply Blockers to Closed) and a one-time post-merge **Refresh Run** populates missing Job Pages.

## Consequences

- The default YAML **Pipeline** flips from `intake-check -> fetch-page -> page-check` to `fetch-page -> page-check -> intake-check` (falling back to Intake only on inconclusive fetches or non-closed extraction failures, never on a confirmed Closed response). **Pipeline Runs**, **Pipeline Preview**, and manual retries reuse cached Job Pages and existing Descriptions; they fetch live only when an open Job has neither.
- **Closed** Jobs leave the **Inbox** and **Unread**, stay visible in **Starred** and **Applied** with a Closed indicator, and clear **Started** and auto-archive otherwise (recording whether closing auto-archived the Job so a later reopening restores only auto-archived Jobs).
- Once a Job reaches `maxClosedFetches` closed fetch outcomes, both **Intake** resubmissions and **Refresh Runs** stop fetching it until a user or **Browser Agent** action (**Apply**, **Applied**, **Apply Proof**, or **Restore**) clears **Closed** and resets the counter.
