# Job ingestion

Ingestion is everything between "a **Source** sent us a URL" and "the person can triage this **Job**", plus keeping
that answer true as postings change and close. Scoring starts where ingestion ends and is covered in
[pipeline.md](pipeline.md).

```mermaid
flowchart LR
  S[Source sends a URL] --> F[App fetches the posting]
  F --> D[One text becomes the Description]
  D --> J[Scoring]
  J --> I[Inbox]
  I -. later .-> F
```

The app trusts what it fetches over what it was told. Sources go out of date, and some send postings that have
already closed.

## 1. Two texts, one Description

| Text | Who provides it | Role |
|---|---|---|
| **Job Page** | The app, by fetching the URL | Preferred. Also proves the posting is still open |
| **Intake description** | The Source, optionally | Fallback when the page cannot be used |

Each text must pass the **Description Check**, one JEV question: is this a usable job description? The
**Description** is the Job Page if it passed, otherwise the Intake description if it passed. The Description is the only Job text
**Judgments** read.

## 2. A check asks one question

Every time the app fetches a posting it asks: **can we read it, and is it still open?** There are four answers.

| Answer | Typical cause | Check outcome |
|---|---|---|
| Yes, readable | The page loads with the posting's text | Goes on to section 4 or 5 |
| No, it is gone | 404 or 410, the hiring system says closed, a redirect to the careers home, "no longer accepting applications" | **Closed** |
| Ask again later | The site rate-limited us | **Deferred** |
| Cannot tell | Server error, network failure, bot challenge, a page with no text | **Inconclusive** |

Code decides this, not JEV. JEV is asked only about text the app managed to read.

## 3. What the person sees

A check outcome describes one fetch. Only some outcomes change what the person sees.

| Outcome | Shown to the person | Why |
|---|---|---|
| **Updated** | An Updated tag with the date, and an Inbox Job becomes **Unread** again. List rows drop the tag when the Job is read, or after 7 days; Job detail keeps it | The recruiter changed the posting, and the Job is queued for scoring again |
| **Closed** | Leaves the **Inbox**. **Archived**, or kept with a Closed badge and its reason if **Starred** or **Applied** | Actionable: stop spending time on it |
| Reopened | The Closed badge goes, and a Job that closing archived returns to the Inbox. A **Started** mark that closing cleared does not come back | The posting is back |
| Open | Nothing | Nothing changed |
| **Deferred**, **Inconclusive** | Nothing | System status. It may be an outage or our own fault, and the person can do nothing about it |

## 4. A Job with no Description yet

```mermaid
flowchart LR
  P{Page text passes?} -->|Yes| DP([Description = Job Page])
  P -->|"No, or the check was Inconclusive"| T{Intake text passes?}
  T -->|Yes| DI([Description = Intake description])
  T -->|"No, and the page was read"| V([Invalid])
  T -->|"No, and the page was not read"| U([Unchecked: try again])
```

- **Unchecked** means pending: no Description yet, and another try is due.
- **Invalid** means the app has stopped trying on its own.
- A posting that is already gone on the first fetch becomes Closed, never Invalid.
- A rate-limited fetch waits as Deferred and does not try the Intake description.

## 5. A Job that already has a Description

```mermaid
flowchart LR
  M{Text meaningfully different?} -->|No| O([Open: nothing changes])
  M -->|Yes| C{New text passes?}
  C -->|Yes| U([Updated: new Description, queued for scoring])
  C -->|No| X([Closed])
```

"Meaningfully different" ignores formatting, dates, applicant counts and spelling fixes. A change counts when
enough words changed, or when a small edit adds or removes a word from the **Candidate**'s **Candidate
Preferences**, such as "remote" or "visa".

A Closed Job whose page is readable again takes the same path: Open or Updated also makes it Reopened.

A page that still loads but no longer describes a job is how many postings die, which is why a failed check on
changed text closes the Job.

## 6. Not knowing has an end

Closed and Inconclusive results are checked again, because sites fail for a while and postings reopen. The
**Give-up rule** stops the re-checking:

> The first check that finds the same result more than 48 hours after it was first seen makes it final.

| Result that lasted | Job becomes |
|---|---|
| Closed | Closed, final. The app stops fetching it |
| Inconclusive, open Job with a Description | Closed, with reason `unreachable` |
| Inconclusive, open Job with no Description | **Invalid**, unless its Intake description passes |
| Inconclusive, Job already Closed | Closed, final, with its original reason |

Reading the page without closing the Job starts the clock over. A rate limit or a detected bot challenge neither counts nor starts over.

## 7. Who starts a check

| Trigger | Fetches the posting? |
|---|---|
| **Intake**, new Job | Yes |
| Intake, known Job with a different Intake description | Yes |
| Intake, a Closed Job sent again | Yes, until its Closed result is final. Being sent again is not proof it reopened |
| Intake, known Job sent again unchanged | No, unless it is Unchecked with no saved page |
| **Refresh Run** | Yes, every Job in its scope |
| **Pipeline Run**, Pipeline **Preview**, manual retry | No. They reuse the saved page, and fetch only for an open Job with no Description and no saved page |
| The person or a **Browser Agent** | No fetch. A Browser Agent can report a posting gone. Apply, marking Applied, an **Apply Proof** and Restore clear Closed |

Refresh Run scopes:

| Scope | Jobs |
|---|---|
| Visible (default) | Inbox, Starred, Started and Applied Jobs that have a Description, skipping Jobs checked in the last 7 days |
| Closed | Closed Jobs whose result is not final, with the same 7-day skip |
| Inconclusive | Jobs whose last check was Inconclusive, Jobs whose rate-limit wait is over, and Unchecked Jobs. No skip |
| All | The three together |

Only a check that read the page or closed the Job counts for the 7-day skip, and the window can be changed per run.
No scope takes Invalid or **Stopped** Jobs, or Jobs whose Closed result is final. Refresh Runs are started by hand on
Runs / Queue.

## 8. Job states

```mermaid
stateDiagram-v2
  [*] --> Unchecked: Intake
  Unchecked --> Described: a text passes
  Unchecked --> Invalid: neither text passes, or Give-up rule
  Unchecked --> Closed: posting gone
  Described --> Closed: posting gone, changed text fails, or Give-up rule
  Closed --> Described: reopened with a passing text, or the person acts on a Job with a Description
  Closed --> Unchecked: the person acts on a Job with no Description
  Closed --> Invalid: reopened, neither text passes
  Invalid --> Closed: posting gone
  Invalid --> Described: new Intake text or a manual retry passes
  Described --> Described: Updated
```

"Described" is not a term of its own: it is a Job with a Description, which goes on to scoring.

## 9. The complete flow

```mermaid
flowchart TD
  F[Fetch the posting] --> R{Can we read it, and is it open?}
  R -->|Gone| CL([Closed])
  R -->|Rate limited| DF([Deferred: retry time saved])
  R -->|Bot or JavaScript challenge| BC([Inconclusive: never final])
  R -->|Cannot tell, other causes| IN[Inconclusive]
  R -->|Readable| H{Job has a Description?}

  H -->|No| P{Page text passes?}
  P -->|Yes| DP([Description = Job Page])
  P -->|No| T{Intake text passes?}
  T -->|Yes| DI([Description = Intake description])
  T -->|No| IV([Invalid])

  H -->|Yes| M{Meaningfully different?}
  M -->|No| OP([Open, or Reopened if it was Closed])
  M -->|Yes| U{New text passes?}
  U -->|Yes| UP([Updated, queued for scoring. Also Reopened if it was Closed])
  U -->|No| CL

  IN --> G{"Still Inconclusive 48 hours after the first time?"}
  G -->|"No, has a Description or is Closed"| KEEP([Job unchanged])
  G -->|"No, open with no Description"| T2{Intake text passes?}
  T2 -->|Yes| DI
  T2 -->|No| UN([Unchecked])
  G -->|"Yes, has a Description or is Closed"| CL
  G -->|"Yes, open with no Description"| T3{Intake text passes?}
  T3 -->|Yes| DI
  T3 -->|No| IV
```

## 10. Precise rules

For readers who need the exact behaviour.

**Deciding the answer**

- A 403 is Inconclusive, with one exception: Workday's "permission denied" answer for a removed posting is Closed.
- If the page was read but the Description Check cannot run, the check is Inconclusive. It starts both clocks over and never becomes final.
- If the page check is set to stop on **Deal breakers** and stops on a Job with no Description, the Job is **Stopped** and the Intake description is not tried. A Job that already has a Description is Closed instead.

**Clocks**

- 48 hours is the default and can be configured.
- "Same result" means the same kind, Closed or Inconclusive, not the same reason.
- Closing clears Started, and archives the Job unless it is Starred or Applied.
- A Closed Job that then stays Inconclusive past the limit becomes final and keeps its original close reason.
- A Browser Agent's report closes the Job without starting the Closed clock.
- Bot and JavaScript challenges, including CAPTCHA pages, never become final. Reading them is tracked in [#107](https://github.com/irae/job-finder/issues/107).

**Reopening and updating**

- A Closed Job reopens when its page is readable again. If the text meaningfully changed, it must also pass the check.
- The Updated tag needs the new text to differ meaningfully from the previous Description. A Job's first Description is not an update.
- When nothing meaningful changed, the saved page is left exactly as it was, so no Judgment goes **Stale**.
- A Job whose Description came from Intake and that had no saved page keeps its Description when the fetched text is not meaningfully different; the fetched page is saved as the baseline for later comparisons.
- Dates and applicant counts are ignored only as lines of their own. Common words and plain numbers never count as Candidate Preferences terms.
- A Pipeline Run or a retry can also change a Description by re-checking the saved page, for example after the Description Check's Threshold changes.

**Queues**

- Intake fetches only while the **Pipeline** is enabled. Refresh Runs work either way, and queue Jobs with a new Description for scoring only while it is enabled.
- Nothing retries an Inconclusive Job on a timer. It takes a Refresh Run or the Source sending it again; an Unchecked Job with no saved page is also fetched by a Pipeline Run, Pipeline Preview or manual retry.
- A Refresh Run never fetches a Job still waiting for a rate-limit retry. The Inconclusive scope leaves it out; Visible and Closed count it as Deferred.
- A changed Intake description does not fetch a Job whose Closed result is final.
- Invalid is final for the app's own checks. A changed Intake description makes the Job Unchecked again, and the person's retry, Pipeline Preview or Pipeline Run, can still give the Job a Description.

## Known limits

- Pages behind bot challenges and pages that need JavaScript cannot be read yet ([#107](https://github.com/irae/job-finder/issues/107)).
- The app sometimes picks the wrong part of a page as the description, which can look like a changed posting ([#108](https://github.com/irae/job-finder/issues/108)).
- There is no scheduler for Refresh Runs.
