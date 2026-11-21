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
A cached copy of a Job's own description page, kept so Judgments never need to fetch it again.
_Avoid_: Description, snapshot, cache

**Apply Form**:
The fields a Job's application asks for, recorded so applying can be automated later.
_Avoid_: Application

### Reviewing jobs

**Inbox**:
The judged Jobs that are not Archived, triaged like a mailbox.
_Avoid_: Feed, list, queue

**Unread**:
A Job in the Inbox whose full description the person has not opened and has not marked Read.
_Avoid_: New, unseen

**Starred**:
A Job the person flagged to come back to, with a star toggle on each Jobs list row. Starred Jobs are the Jobs a Prompt is previewed on.
_Avoid_: Saved, favorite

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

**Context template**:
The Markdown part of a Prompt that builds what JEV reads about a Job, with a Job placeholder and an optional Profile placeholder.
_Avoid_: Question text, body

**Question**:
One typed ask in a Prompt: Yes / No, Rating, or Single choice. Each carries its own instructions and answer criteria.
_Avoid_: Dimension, criterion, metric

**Threshold**:
The probability at or above which a Yes / No answer resolves to yes. Changing it re-reads saved answers without asking JEV again.

**Deal breaker**:
A Yes / No Question whose no hides the Job when Hide deal breakers is on. Jobs with missing, skipped, failed, or Stale answers are never hidden.
_Avoid_: Knockout, filter

**In use**:
A Prompt the Inbox reads, switched on with Use in Inbox. Several can be in use at once. A run asks JEV only when there is no matching answer for the Prompt and Job.
_Avoid_: Active, enabled

**Judgment**:
The answers to one Prompt's Questions for one Job, resolved into certain results, made against one specific version of every Input. A Job accumulates many Judgments over time.
_Avoid_: Score, evaluation, rating

**Input**:
Anything fixed that a Judgment depends on besides the Job itself: the Prompt, the Profile, the Judge. Each Input carries a version.
_Avoid_: Config, settings

**Stale**:
A Judgment made against an Input version that is no longer current. Changing only a Threshold or Deal breaker does not make a Judgment Stale.

**Preview**:
Running one Prompt, or every Prompt in use, on a single Job to inspect each answer before a full run. A Preview is kept, but its answers affect the Inbox only after a full run adopts them for matching Inputs.
_Avoid_: Dry Run, test run

**Example Job**:
A public Job posting checked into the app, used for Previews when no Job is Starred.
_Avoid_: Sample, fixture

**Sample**:
A set of Jobs to judge together, either picked by hand or drawn at random.
_Avoid_: Batch, subset

**Dry Run**:
Judging a Sample against draft Input versions to compare with current Judgments, without making the draft current. How the person tunes the Prompt and Profile by hand. Unlike a Preview, it covers many Jobs and compares against current Judgments.
_Avoid_: Test run, eval

**Final Score**:
The single number that combines a Judgment's Dimensions to rank Jobs.
_Avoid_: Overall score, rank
