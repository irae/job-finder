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
A Job the person flagged to come back to, with a star toggle on each Inbox row. Starred Jobs are also the samples the person previews a Prompt on.
_Avoid_: Saved, favorite

**Archived**:
A Job the person took out of the Inbox with one click. Archived Jobs are kept and can come back; nothing is ever deleted.
_Avoid_: Deleted, dismissed, hidden

### Judging jobs

**Profile**:
The person's skills, experience, and preferences that every Judgment compares a Job against.
_Avoid_: CV, resume

**Dimension**:
One aspect a Judgment scores from 0 to 1, such as profile fit, hireable remotely from the person's country, or visa sponsorship likely.
_Avoid_: Criterion, metric, question

**Eligible**:
A Job that could hire the person remotely from where they live, or that offers visa sponsorship. Remote only within another country is not Eligible.
_Avoid_: Truly remote, fully remote

**Judge**:
A model together with its settings that produces Judgments. Changing the model or its settings makes a different Judge.
_Avoid_: Worker, evaluator, grader

**Tiebreaker**:
A second Judge consulted only when the first Judge's scores are too uncertain to act on.
_Avoid_: Reviewer, fallback

**Judgment**:
One Judge's Dimension scores and role summary for one Job, made against one specific version of every Input. A Job accumulates many Judgments over time.
_Avoid_: Score, evaluation, rating

**Input**:
Anything fixed that a Judgment depends on besides the Job itself: the prompt, the Profile, the Judge. Each Input carries a version.
_Avoid_: Config, settings

**Stale**:
A Judgment made against an Input version that is no longer current.

**Sample**:
A set of Jobs to judge together, either picked by hand or drawn at random.
_Avoid_: Batch, subset

**Dry Run**:
Judging a Sample against draft Input versions to compare with current Judgments, without making the draft current. How the person tunes the prompt and Profile by hand.
_Avoid_: Test run, preview, eval

**Final Score**:
The single number that combines a Judgment's Dimensions to rank Jobs.
_Avoid_: Overall score, rank
