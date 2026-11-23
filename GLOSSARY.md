# Job Finder

Finds job openings a person can actually be hired for from where they live, judges how well each fits their Profile, and keeps every result so it can be re-judged without fetching again.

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

**Job Page**:
A cached copy of a Job's own description page, kept so Judgments never need to fetch it again. Its description, extracted from a successful fetch, is the only text a Judgment reads about the Job.
_Avoid_: Description, snapshot, cache

**Not fetched**:
A Job that came in through Intake and has no Job Page yet. It cannot be judged until it is fetched.
_Avoid_: Pending, new

**Invalid**:
A fetched Job whose Job Page yielded no usable description. It is never judged, never Starred, and stays out of every list except Starred.
_Avoid_: Skipped (it sounds like a choice), broken, failed

**Apply Form**:
The fields a Job's application asks for, recorded so applying can be automated later.
_Avoid_: Application

### Reviewing jobs

**Inbox**:
Every Job that is not Archived, triaged like a mailbox. Judgment answers rank and annotate the Inbox; they do not decide what is in it.
_Avoid_: Feed, list, queue

**Unread**:
A Job in the Inbox whose full description the person has not opened and has not marked Read.
_Avoid_: New, unseen

**Read**:
A Job whose detail page or posting the person opened, or that they marked Read. Only the person changes it: starring, archiving, restoring and new Judgments leave it as it was.

**Starred**:
A Job the person flagged to come back to. Starred Jobs that are not Archived are the Jobs a Prompt is previewed on and the Jobs a JEV batch judges. Archiving keeps the star, so restoring brings the Job back as Starred. An Invalid Job cannot be Starred.
_Avoid_: Saved, favorite

**Incomplete**:
A Job with no Answered or Stale Judgment for at least one Prompt in use: it is Not fetched, Invalid, or Not judged for that Prompt. In production, lists hide Incomplete Jobs unless the person asks to see them; outside production, each list shows them until the person turns that off. Invalid Jobs stay hidden even when shown, except in Starred.
_Avoid_: Unjudged, pending

**Archived**:
A Job the person took out of the Inbox with one click. Archived Jobs are kept and can come back; nothing is ever deleted.
_Avoid_: Deleted, dismissed, hidden

### Judging jobs

**Profile**:
The person's skills, experience, and preferences that every Judgment compares a Job against.
_Avoid_: CV, resume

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
The identity of a saved Prompt together with its Job-independent Inputs: its JEV-facing definition, the Judge, and the Profile when used. Runs match and resume automatically by Unique Prompt.
_Avoid_: Prompt hash, prompt version

**Context template**:
The Markdown part of a Prompt that builds what JEV reads about a Job, with a Job placeholder and an optional Profile placeholder.
_Avoid_: Question text, body

**Question**:
One typed ask in a Prompt: Yes / No, Rating, or Single choice. Each carries its own instructions and answer criteria.
_Avoid_: Dimension, criterion, metric

**Threshold**:
The probability at or above which a Yes / No answer resolves to yes. Changing it re-reads saved answers without asking JEV again.

**Deal breaker**:
A Yes / No Question whose no hides the Job when Hide deal breakers is on. Jobs that are Not judged, or whose answer is Stale, are never hidden by it.
_Avoid_: Knockout, filter

**In use**:
A Prompt the Inbox reads, switched on with Use in Inbox. Several can be in use at once. A run asks JEV only when there is no matching answer for the Prompt and Job.
_Avoid_: Active, enabled

**Judgment**:
The answers to one Prompt's Questions for one Job, resolved into certain results, made against one specific version of every Input. A Job accumulates many Judgments over time. For each Prompt in use a Job is Not fetched, Invalid, Not judged, Stale or Answered. Outside the Judgment screen, a Job's Judgment means all of them together for the Prompts in use: one list of Questions, in Prompt order, with no Prompt headings. One Prompt's part of it is a Judgment row, a term for the Judgment screen and the code only.
_Avoid_: Score, evaluation, rating

**Input**:
Anything fixed that a Judgment depends on besides the Job itself: the Prompt, the Profile, the Judge. Each Input carries a version.
_Avoid_: Config, settings

**Stale**:
A Judgment made against an Input version that is no longer current. Its answers still show, dimmed, and still count for the Final Score and for completeness; a Question added since then shows as not asked in that version. Changing only a Threshold or Deal breaker does not make a Judgment Stale.

**Answered**:
A Judgment JEV answered against the current version of every Input. Only JEV's answers are kept as Judgments, current or Stale. A failed JEV call saves no Judgment. A later Preview or new Run can ask again, but resuming the same Run skips Jobs that already had a non-429 attempt.

**Not judged**:
A Job that has a usable description but no Answered or Stale Judgment for a Prompt in use, because it was never run, the Prompt is new, or the last call failed.
_Avoid_: Missing, unjudged, pending

**Preview**:
Running one saved Prompt, or every Prompt in use, on a single Job (or switching to a JEV batch across all Starred Jobs) from the Judgment screen to inspect answers before a Run. A Preview's Judgment is kept like any other: on a Job it counts in the Inbox exactly as a Run's would. A Prompt must be saved before it can be previewed.
_Avoid_: Dry Run, test run

**Example Job**:
A public Job posting checked into the app, used for Previews when no Job is Starred.
_Avoid_: Sample, fixture

**Sample**:
A set of Jobs to judge together, either picked by hand or drawn at random.
_Avoid_: Subset

**JEV batch**:
Judging every Starred Job with one saved Prompt, or every Prompt in use, from the Judgment screen, reusing matching saved answers. How the person checks tuned Prompts on the Jobs they picked.
_Avoid_: Starred Run, dry run, test run

**Run**:
Judging a chosen selection of eligible Inbox Jobs with one saved Prompt on the Runs screen, one at a time, reusing matching saved answers and resuming an unfinished Run automatically by Unique Prompt.
_Avoid_: Bulk run, batch run, dry run, test run

**Final Score**:
The average of a Job's Rating answers across every Prompt in use, used to rank Jobs. Stale answers count and are marked Stale.
_Avoid_: Overall score, rank
