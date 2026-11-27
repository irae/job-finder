# Writing `README.md`

Rules for creating or updating `README.md`. Load this file before editing `README.md`.

## Exemption from `GLOSSARY.md`

`README.md` is a public marketing and project entry point, not a technical spec or domain model. It is explicitly exempt from `GLOSSARY.md`. Write in plain, reader-friendly product English and actively avoid internal jargon.

Keep the closing **Note on terminology** at the bottom of `README.md` so readers and agents know `GLOSSARY.md` (following Matt Pocock's domain-modeling methodology) owns technical vocabulary and `README.md` intentionally departs from it.

### Terminology map

Use the right-hand product terms in `README.md` (and on the public website) while keeping the left-hand canonical terms in code, specs, and `GLOSSARY.md`:

| Code, specs & `GLOSSARY.md` | `README.md` & website |
| --- | --- |
| `Judgment` / `Judgments` | **Scoring** / **Scores** |
| `Prompt` / `Unique Prompt` | **scoring rubric** / **scoring prompt** (lowercase) |
| `Intake` | **job ingestion API** (name `POST /api/intake` only in the technical API/setup section) |
| `Source` | **job sources** / **external collectors** (lowercase) |
| `Job Page` | **cached job posting** / **job description** |
| `Candidate` / `Profile` / `Candidate Preferences` | **your profile and job preferences** (lowercase) |
| `Inbox` | **Inbox** (already standard everyday English) |
| `Run` / `JEV batch` / `Preview` | **batch scoring runs** / **live preview** |
| `Deal breaker` / `Threshold` | **deal-breakers** / **pass thresholds** (lowercase) |
| `Browser Agent` / `Apply Proof` | **browser agent** / **application receipt** |

## Voice, audience & positioning

- **Audience:** Hiring managers, engineering leaders, and engineers evaluating both the product and the maintainer's ability to ship real software and lead AI agent workflows end-to-end.
- **Tone:** Sharp, confident, engineering-first, and grounded in concrete facts verifiable in the repo. Lead with strong technical highlights at the top without hype or arrogance, then organize the deeper explanations cleanly underneath.
- **JEV & System 1:** Highlight **JEV** (`jev-1.14.0`) and **System 1** scoring accurately—this is the maintainer's first System 1 project. Link once to TypeSafe's homepage in `README.md`.
- **Adversarial design & workflow:** Describe the real multi-stage engineering workflow (grilling, domain modeling, primary-source research, competing offline HTML prototypes across Claude with Anthropic's `frontend-design` skill, OpenAI Codex, and a design-taste critique pass, parallel worktree execution, two-axis Spec + Standards review, and CI/CD) grounded in actual repo evidence.

## Required links, credits & notices

- **Matt Pocock credit:** Explicitly credit Matt Pocock for the skills framework the maintainer followed as closely as possible. Keep the link to Matt Pocock's skills repository in `README.md` **only**—never place that URL in other tracked docs, so agents are not redirected there unnecessarily.
- **Tracker & GitHub snapshot notice:** State clearly that active development happens on a private Forgejo instance (the project's main tracker is a private Forgejo, treated as public, not GitHub), GitHub receives snapshots of `main` only for now, and GitHub issues and pull requests are not monitored.
- **Author & hiring block:** State that the maintainer, Irae Carvalho, is available for hire as of December 2026 and include only the approved contact links: `irae@irae.pro.br`, `https://github.com/irae`, and `https://www.linkedin.com/in/iraee/`.
- **Screenshots:** Reference `docs/screenshots/inbox.png` and `docs/screenshots/job-detail.png` with descriptive alt text and captions.

## Privacy & hygiene checks

- Treat every line as public. Omit any specific job source or job-finding workflow, country/region/target market (directly or by hint), private hostnames or paths, provider/proxy configuration, and private harness aliases or delegation tool names.
- Keep `README.md` free of private tracker issue numbers (`#NN`) and commit SHAs.
- Before committing changes to `README.md` or this file, verify no issue numbers or commit SHAs slipped in (`git grep -nE '#[0-9]+|[0-9a-f]{7,40}' -- README.md docs/agents/readme-writing.md`) and let the pre-commit privacy hook run without bypassing it.
