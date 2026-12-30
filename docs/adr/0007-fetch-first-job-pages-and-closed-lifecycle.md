# Fetch-first Job Pages and a separate Closed lifecycle

The **Pipeline** fetches the **Job Page** first and prefers it over the **Intake description**, because Intake text can be outdated or describe an opening that has already closed. **Closed** is its own state with its own close reason, so a closed Job keeps its Description and Judgments. Closures are detected from HTTP status (`404`/`410`), ATS API signals and closed-page text. JEV is the last resort, called only when a page's text meaningfully changes; minor edits don't count unless they add or remove terms from the **Candidate**'s **Profile** or **Candidate Preferences**.

## Considered Options

- **Check Intake first and refresh pages separately**: leaves new Jobs without a Job Page until a Refresh Run, needs separate code paths for Intake-described and Page-described Jobs, and spends JEV calls on closed or outdated postings.
- **Use `Invalid` or `Apply Blocker` for closed openings**: `Invalid` discards the Description and hides the Job from Starred and Applied. `Apply Blocker` is specific to Browser Agent application attempts and always archives the Job.
- **Fetch missing Job Pages in a startup migration**: blocks startup on hundreds of HTTP requests and fails offline. Migrations don't use the network; a **Refresh Run** fills in missing Job Pages.

## Consequences

- The default **Pipeline** order is `fetch-page -> page-check -> intake-check`. Intake is the fallback for inconclusive fetches and pages without a usable description, never for a confirmed Closed page.
- **Pipeline Runs**, **Pipeline Preview** and manual retries reuse cached Job Pages and existing Descriptions; they fetch live only when an open Job has neither.
- **Closed** Jobs leave the **Inbox** and **Unread**. **Starred** and **Applied** Jobs stay visible with a Closed indicator; the rest clear **Started** and are archived. The Job records whether closing archived it, so reopening restores only those Jobs.
- After `maxClosedFetches` closed fetches (app config, default `3`), **Intake** resubmissions and **Refresh Runs** stop fetching the Job until a user or **Browser Agent** action (**Apply**, **Applied**, **Apply Proof** or **Restore**) clears **Closed** and resets the counter.
