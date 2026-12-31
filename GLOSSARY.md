# Job Finder

Finds job openings a person can actually be hired for from where they live, judges how well each fits their Profile, and keeps the evidence needed to judge them again without another fetch.

## Language

### Finding jobs

**Source**:
Anything outside the app that finds Jobs and submits them through Intake: a crawler, a search agent, a person pasting links. The app knows nothing else about it.
_Avoid_: Scraper, provider, board

**Intake**:
The app's API through which Sources submit Jobs, whenever and however often they like. Everything after Intake is the app's work.
_Avoid_: Import, ingest, upload

**Job**:
One opening, identified by its posting URL. The same posting URL submitted twice, by any Source, is the same Job.
_Avoid_: Posting, listing, opening

**Intake description**:
The description text a **Source** submitted with a **Job** through **Intake**, if any. It is the fallback source for the **Description** when the **Job Page** cannot be fetched or extracted, or fails its **Description Check**.
_Avoid_: Posting text

**Job Page**:
A cached copy of a **Job**'s own description page. It is the preferred source for the **Description** whenever it is available and passes the **Description Check**.
_Avoid_: Snapshot, cache

**Description**:
The text a **Judgment** reads about a **Job**: its **Job Page**'s description if that passed the **Description Check**, otherwise its **Intake description** if that passed. A Job has at most one Description. When a check replaces it with a meaningfully different one, the Job is marked Updated with the date.
_Avoid_: Job text, body

**Description Check**:
The **Pipeline** step that decides whether a candidate **Description** is a usable posting. It runs on the fetched **Job Page** first and falls back to the **Intake description** only when fetching or checking a live page does not succeed.
_Avoid_: Preflight, quality check

**Unchecked**:
A **Job** that is not **Closed** and has no **Description** yet, with a check or retry still due. It cannot be judged. It ends with a Description, Closed or **Invalid**, except while its checks are **Deferred**, meet a bot or JavaScript challenge ([#107](https://github.com/irae/job-finder/issues/107)), or cannot run the **Description Check**.
_Avoid_: Not fetched, pending, new

**Invalid**:
A **Job** that is not **Closed** and has no **Description**, either because its **Job Page** was read and neither that text nor the **Intake description** passed the **Description Check**, or because the page could not be read within the **Give-up rule** and the Intake description is missing or failed. It is final for automatic checks: only a changed Intake description, or a person's retry, **Preview** or **Run**, can still give it a Description. It is never judged or **Starred**, and stays out of every list except Starred and **Archived** when it has an **Apply Blocker**.
_Avoid_: Skipped (it sounds like a choice), broken, failed

**Inconclusive**:
The outcome of a check that could not tell whether a **Job**'s posting is open: the page was unreachable, blocked or had no text, or its **Description Check** could not run. It says what one check found, not what the Job is, and changes nothing by itself.
_Avoid_: Failed, unknown

**Deferred**:
The outcome of a check the posting site refused with a rate limit, with a time to retry. Like **Inconclusive**, it does not change the **Job**.
_Avoid_: Postponed, skipped

**Give-up rule**:
The first check that finds the same result, **Closed** or **Inconclusive**, more than 48 hours (configurable) after that result was first seen makes it final, and automatic checks stop. A Closed **Job** stays Closed. Any other Job becomes Closed as `unreachable` if it has a **Description**, or **Invalid** if it has none. Reading the page without closing the Job starts over. **Deferred** checks and detected bot or JavaScript challenges neither count nor start over.
_Avoid_: Timeout, retry limit

### Reviewing jobs

**Inbox**:
Every **Job** that is neither **Archived**, **Stopped**, **Closed**, **Started**, nor **Applied**, triaged like a mailbox. Hiding **Deal breakers** is a view preference, not a **Pipeline** stop.
_Avoid_: Feed, list, queue

**Unread**:
A Job in the Inbox whose full description the person has not opened and has not marked Read, or whose **Description** was updated since.
_Avoid_: New, unseen

**Read**:
A Job whose detail page or posting the person opened, or that they marked Read. Starring, archiving, restoring and new Judgments leave it as it was; an updated **Description** makes an **Inbox** Job **Unread** again.

**Starred**:
A Job the person flagged to come back to. Non-Archived Starred Jobs appear in the Starred Preview Job group and may also appear in other groups; a JEV batch judges the selected Preview Job group. Archiving keeps the star, so restoring brings the Job back as Starred. An Invalid Job cannot be Starred.
_Avoid_: Saved, favorite

**Started**:
A Job whose application is in progress — either Apply was clicked or a Browser Agent acknowledged responsibility for bringing the person up to submission — and that has not yet been confirmed Applied. Started Jobs leave the Inbox, Unread, and Inbox Runs, appear in the Started view unless Archived, and stay in Starred if Starred. Becoming **Closed** or reporting an **Apply Blocker** clears Started.
_Avoid_: Pending, in-progress, queued

**Applied**:
A Job whose application is confirmed, either manually by the person (`user-confirmed`) or through an Apply Proof from a Browser Agent (`agent-confirmed`). Applied Jobs leave the Inbox, Unread, Started, and Inbox Runs, appear in the Applied view unless Archived, and stay in Starred if Starred. Marking a Job Applied or posting an Apply Proof clears **Closed**; an Applied Job can only be unmarked from the Applied view.
_Avoid_: Submitted, sent

**Apply Blocker**:
A Browser Agent's report that a Job cannot be applied to: `job-not-found`, `job-unavailable`, `job-closed`, `candidate-ineligible`, or `other`, with an optional short reason. It is stored separately from `applied` and **Closed**; reporting `job-not-found`, `job-unavailable`, or `job-closed` also marks the Job **Closed** (leaving **Starred** and **Applied** Jobs un-archived), while other blockers archive the Job and clear **Started**. Restoring keeps the blocker visible; applying again, marking Applied, or posting an Apply Proof clears it.
_Avoid_: Apply failure, application status

**Apply Proof**:
A JSON record written to disk under `data/apply-proofs/` when an external Browser Agent confirms a submitted application, marking the Job Applied (`agent-confirmed`) and recording when it was submitted.
_Avoid_: Receipt, submission log, Apply Form

**Browser Agent**:
An external interactive AI agent paired with Job Finder via a short-lived one-time pairing token exchanged for a 12-hour Bearer token. It listens on a one-way WebSocket for real-time Apply requests and uses REST endpoints to recover pending Jobs, acknowledge them, download Candidate documents and Candidate files, read and store captured form answers, and post an Apply Proof after the person reviews and submits in a visible browser.
_Avoid_: Scraper, autofiller, headless runner

**Incomplete**:
A **Job** missing a required **Judgment** or whose **Pipeline** could not finish required work, including Final Score. Triage views can hide Incomplete Jobs, but **Stopped** Jobs stay out of triage whether or not Incomplete Jobs are shown.
_Avoid_: Unjudged, pending

**Archived**:
A Job the person took out of the Inbox with one click, a Job a Browser Agent could not apply to and reported with an Apply Blocker, or a **Closed** Job that is neither **Starred** nor **Applied**. Archived Jobs are kept and can come back; restoring a Job with an Apply Blocker keeps its blocker visible. Nothing is ever deleted.
_Avoid_: Deleted, dismissed, hidden

**Closed**:
A **Job** whose posting is no longer open, detected by a **Refresh Run**, an **Intake** fetch, or a **Browser Agent**, or could not be reached within the **Give-up rule** (`unreachable`), with a recorded close reason. It keeps any **Description** and **Judgments** intact, leaves the **Inbox** and **Unread**, stays visible in **Starred** and **Applied** with a Closed indicator, and clears **Started** and auto-archives otherwise. A readable page can reopen it until the result is final; Apply, marking Applied, an **Apply Proof** and restoring always clear it.
_Avoid_: Invalid, expired, gone, dead

**Stopped**:
A **Job** withheld from all triage views because a **Pipeline** step was configured to stop on a **Deal breaker**. The Job remains Stopped until a completed Pipeline attempt clears the stop, and can be retried from the Stopped group on the Judgment screen.

### Judging jobs

**Candidate**:
The person being matched to Jobs, as the app knows them: their Profile, what they bring to a Job, their Candidate Preferences, what they want from it, and their Candidate files.
_Avoid_: User, applicant

**Candidate document**:
A Profile or Candidate Preferences: a Markdown document a Prompt can read.

**Candidate file**:
A PDF the person uploads for a Browser Agent to attach to applications, such as a resume or cover letter. The app only stores and lists Candidate files; it never reads them or knows how each is used.
_Avoid_: Attachment, resume, document

**Profile**:
The person's skills and experience that a Judgment compares a Job against when its Prompt uses it. Several titled Profiles can be kept, such as one per kind of role; exactly one is in use. A resume PDF is a Candidate file, not the Profile.
_Avoid_: CV, resume

**Candidate Preferences**:
What the person wants from their next Job, such as pay, work arrangement, or responsibilities, kept as Markdown apart from the Profile and read only by Prompts that use it. Several titled Candidate Preferences can be kept; exactly one is in use.
_Avoid_: Taste, requirements, wishlist

**Eligible**:
A Job that could hire the person remotely from where they live, or that offers visa sponsorship. Remote only within another country is not Eligible.
_Avoid_: Truly remote, fully remote

**Judge**:
A model together with its settings that produces Judgments. Changing the model or its settings makes a different Judge.
_Avoid_: Worker, evaluator, grader

**Tiebreaker**:
A second Judge consulted only when the first Judge's scores are too uncertain to act on.
_Avoid_: Reviewer, fallback

**Prompt**:
An Input the person writes: a context template and an ordered list of Questions. A Prompt is not itself a Judgment, and archiving one keeps it readable and restorable.
_Avoid_: Question text, template

**Unique Prompt**:
The identity of a saved Prompt together with its Job-independent Inputs: its JEV-facing definition, the Judge, and each Candidate document (Profile or Candidate Preferences) it uses. A Pipeline Run's digest includes the Unique Prompt of every bound Prompt. Historical Prompt Runs still match by Unique Prompt.
_Avoid_: Prompt hash, prompt version

**Context template**:
The Markdown part of a Prompt that builds what JEV reads about a Job, using optional placeholders for Job, Job Metadata, Profile, Candidate Preferences, and Outlet. Prompts in use require Job, the Final Score Prompt requires Outlet, and the Description Check Prompt may use only Job and Job Metadata; Prompts with neither Job nor Outlet can still be saved and previewed.
_Avoid_: Question text, body

**Outlet**:
A **Context template** placeholder (`<Outlet>`) that renders **Judgments** from all ordinary scoring **Prompts** in the **Pipeline** as Markdown, omitting Questions marked **Exclude from Final Score**.
_Avoid_: PipelineOutput, pipeline output

**Job Metadata**:
The structured details from a Job's latest Intake submission, such as title, salary, locations and work arrangement, that a Prompt can include with its Job Metadata placeholder. It is Intake evidence, read alongside the Description, not a replacement for it.
_Avoid_: Posting data

**Question**:
One typed ask in a Prompt: Yes / No, Rating, or Single choice. Each carries its own instructions and answer criteria.
_Avoid_: Dimension, criterion, metric

**Exclude from Final Score**:
A **Question** setting that leaves the Question and its answer out of **Outlet** without changing its **Judgment**, triage filters, or **Deal breaker** behavior.

**Threshold**:
The probability at or above which a Yes / No answer resolves to yes. Changing it re-reads saved answers without asking JEV again.

**Deal breaker**:
A Yes / No **Question** whose no can hide the **Job** when Hide deal breakers is on, or stop the **Pipeline** when its step is set to stop on Deal breakers. **Stale** answers can hide a Job in a triage view but do not stop a Pipeline attempt.
_Avoid_: Knockout, filter

**In use**:
An ordinary scoring **Prompt** included in the current **Pipeline**, or the **Profile** or **Candidate Preferences** selected with Use in Judgments. Several Prompts can be in use at once, but only one Profile and one Candidate Preferences.
_Avoid_: Active, enabled

**Judgment**:
The answers to one Prompt's Questions for one Job, resolved into certain results, made against one specific version of every Input. For each ordinary scoring **Prompt** and the **Final Score Prompt**, a **Job** keeps at most one **Judgment**. Only a successful evaluation that still applies can replace it, even when it is **Stale**; a failure, a cancellation or an edit never does. A replaced Judgment is gone, so restoring its Inputs asks JEV again. Answers kept for a Description Check or an **Example Job** are not a Job's Judgment. For each Prompt in use a Job is Unchecked, Invalid, Not judged, Stale or Answered. Outside the Judgment screen, a Job's Judgment means all of them together for the Prompts in use: one list of Questions, in Prompt order, with no Prompt headings. One Prompt's part of it is a Judgment row, a term for the Judgment screen and the code only.
_Avoid_: Score, evaluation, rating

**Input**:
Anything fixed that a Judgment depends on besides the Job itself: the Prompt, the Judge, and the Profile or Candidate Preferences when the template uses them. Each Input carries a version.
_Avoid_: Config, settings

**Stale**:
A Judgment made against an Input version that is no longer current, or against a Description or Job Metadata the Job no longer has. Stale is worked out each time a Judgment is read, never saved, so editing an Input changes no Job. Its answers still show, dimmed, and still count for the Final Score, deal breakers, and completeness; a Question added since then shows as not asked in that version. Changing only a Threshold or Deal breaker does not make a Judgment Stale. A Final Score Judgment is Stale when the **Outlet** it read would print differently now; different answers that print the same Outlet leave it current.

**Answered**:
A Judgment JEV answered against the current version of every Input. Only JEV's answers are kept as Judgments, current or Stale. A failed JEV call saves no Judgment; the last failure is diagnostic metadata for that input, not a Judgment. A later Preview or Pipeline Run can ask again. Resuming a Pipeline Run skips Jobs that already reached an outcome.

**Last judged**:
When JEV last answered for a Job and any of its Prompts in use or its Final Score Prompt, including answers since replaced. Adopting an older matching answer does not move it back.
_Avoid_: Last evaluated, judged at

**Not judged**:
A Job that has a Description but no Answered or Stale Judgment for a Prompt in use, because it was never run, the Prompt is new, or the last call failed. It is a Judgment state, not a Pipeline Run selection. A Pipeline Run selects Not run, Incomplete, Stale, Stopped, or Invalid Jobs.
_Avoid_: Missing, unjudged, pending

**Preview**:
Running one saved **Prompt** on a **Job**, or the current **Pipeline** on one **Job** or every **Job** in the selected Preview Job group, from the Judgment screen to inspect the result. A Preview never reads Stale data, and its Judgments are kept and count in the Inbox like a Run's. A Prompt must be saved before it can be previewed.
_Avoid_: Dry Run, test run

**Example Job**:
A public **Job** posting checked into the app, always available in the **Preview** Job groups.
_Avoid_: Sample, fixture

**Sample**:
A set of Jobs to judge together, either picked by hand or drawn at random.
_Avoid_: Subset

**JEV batch**:
Judging every Job in a selected Preview Job group with one saved Prompt, or every Prompt in use, from the Judgment screen, reusing matching saved answers. How the person checks tuned Prompts on the Jobs they picked.
_Avoid_: Starred Run, dry run, test run

**Run**:
Running the current Pipeline from step 1 over a chosen selection of active Jobs on Runs / Queue, with parallel workers, reusing matching saved answers. Archived, Started, Applied, and **Closed** Jobs stay out. An unfinished Run resumes when the Pipeline digest and the selection match. Intake keeps its own serial worker. Past single-Prompt Runs remain readable as Prompt Runs.
_Avoid_: Bulk run, batch run, dry run, test run

**Refresh Run**:
Re-fetching the URLs of Visible, Closed or Inconclusive **Jobs**, or all three, on Runs / Queue. It finds **Closed** openings and updated **Descriptions**, settles **Unchecked** Jobs, and enqueues Jobs with a new Description on the **Pipeline**.
_Avoid_: Batch, liveness check, availability run

**Pipeline**:
The dependent steps a single **Job** goes through from **Intake** to the **Inbox**. It starts by fetching the **Job Page** and running the **Description Check**, and ends with the **Final Score Prompt** unless the Job is **Closed**, **Stopped**, or cannot finish.
_Avoid_: Workflow, chain, flow, automated run

**Description Check Prompt**:
The saved, non-archived Prompt (not in use on its own) assigned to the Pipeline's Description Check, with exactly one Yes / No Question whose yes means the description under check passes. When none is assigned, the Pipeline does not run: Jobs that already have a Description keep it, and other Jobs cannot get one.
_Avoid_: Preflight Prompt, quality check Prompt

**Final Score Prompt**:
The saved, non-archived Prompt (not in use on its own) assigned to the Pipeline's required final step, using `<Outlet>` and Rating questions only, to produce a Job's Final Score.
_Avoid_: Final Prompt, scoring prompt, summary prompt

**Final Score**:
The 0–100 score used to rank Jobs in the Inbox and other Job lists, produced by the Final Score Prompt's Rating answers. When no Final Score Prompt is configured or judged for a Job, it falls back to the average of Ratings across Prompts in use and is marked Stale.
_Avoid_: Overall score, rank
