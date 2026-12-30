# Job Finder

**Job Finder uses AI to rank job openings against your criteria and shows you what drove each score.**

I built it for my own job search. When a promising role ranks low, I can trace the score back to a single answer, adjust the rule and see which other openings I might have missed.

Today you can [self-host Job Finder](INSTALL.md). I’m considering turning it into a small product for people who’d like the same help sorting through job postings without running their own server.

The scoring pipeline uses **JEV**, a System 1 decision model from [TypeSafe](https://typesafe.ai/). You write the questions, set the pass thresholds and decide which answers are deal-breakers. When you pick a role, an optional browser agent fills out the application and **stops before submission** for your review.

> **Built by [Irae Carvalho](#about-the-author)** · Available for hire as of **December 2026** · [How I built it with AI agents](#built-end-to-end-with-ai-agents)

---

## Why this project is worth a look

- **One scoring engine, three ways to use it.** Job Finder scores new postings as they arrive. Preview the [YAML pipeline](docs/pipeline.md) on a single opening, then run the same steps across a backlog with up to eight workers. You can see the estimated cost before starting and resume an interrupted run.
- **A trade-off I tested.** This is my first System 1 project. In a [20-call comparison](docs/jev.md#why-we-dont-group-jobs-in-production), grouping three postings with a shared profile saved **37.3% of input tokens**. But some answers shifted more than they did on repeated calls for a single posting. I kept one posting per request and cut repeat calls by reusing saved answers.
- **A stack I can run myself.** Node.js 26 runs TypeScript directly, SQLite stores scores and run history, and Vue 3 serves as the UI. GitHub Actions builds and smoke-tests the [Docker image](Dockerfile) before deployment.

---

## Screenshots

![Job Finder Inbox showing roles ranked by overall score, compact scoring tags, rating gauges, deal-breaker filter, and triage sidebar](docs/screenshots/inbox.png)
*The Inbox: roles ranked by overall score with compact scoring tags, rating gauges, deal-breaker filtering, and Unread/Starred/Started/Applied/Archived views.*

![Detailed scoring view showing per-question JEV probabilities, confidence scores, rating levels, and pass thresholds](docs/screenshots/job-detail.png)
*Detailed scoring: inspect per-question JEV probability distributions, confidence scores, and pass thresholds.*

---

## How it works

```mermaid
flowchart TD
    Postings["External job sources"] -->|Job ingestion API| Scoring["Job Finder scores openings with JEV"]
    Criteria["Your profile and scoring rules"] --> Scoring
    Scoring --> Inbox["Ranked Inbox"]
    Inbox -->|Skip| Archive["Archive"]
    Inbox -->|Apply| Agent["Browser agent fills the form"]
    Agent --> Review["You review and submit"]
    Review -->|Confirm submission| Applied["Job Finder records the application"]
```

### 1. Check the job description

Job sources stay outside the app. The [job ingestion API](INSTALL.md#submit-jobs-via-the-ingestion-api) accepts posting URLs, descriptions and optional metadata. A background worker fetches the posting first, extracts its description without a model, and checks it against your rubric. If the posting can’t be read or its text fails the check, the worker can fall back to the submitted description. A confirmed closure stops scoring.

### 2. Decide what’s worth scoring

Define the steps and their dependencies in YAML, connect them to saved scoring rubrics in the UI, and inspect the resulting flowchart. A step can wait for all prerequisites or proceed when any one of them is met.

For example, you might require a role to include hands-on engineering. A failed check can stop the pipeline before it spends another model call on that opening. If it’s a preference rather than a requirement, keep scoring and filter the result in the Inbox instead.

Each rubric pairs Markdown context with questions about the posting, your profile and your job preferences. **JEV (`jev-1.14.0`)** returns calibrated yes/no probabilities, ratings on levels you define, or a choice among named options. A final rubric uses the answers you choose to include to produce a **0–100 score**.

![Pipeline editor with a flowchart above the scoring rubric selectors and YAML definition](docs/screenshots/pipeline.png)
*The editor shows how description checks and scoring steps depend on each other.*

### 3. Preview one opening or rescore a backlog

Use a live preview to see which steps ran, which were skipped and where a posting stopped. A preview on a real opening saves its results, just like automatic scoring. Editing the pipeline alone never starts a batch.

In **Runs / Queue**, select postings with missing, incomplete or stale scores, retry stopped or invalid postings, or run the full pipeline on all eligible openings. Scoring runs and previews use cached descriptions. They visit a posting site only for an opening that has no description and no cached posting yet. Before a scoring run, Job Finder shows the number of matches, an upper bound on JEV calls and an estimated cost.

- **Watch the work.** Track progress, model calls, estimated spend and rate-limit waits while new postings continue to arrive.
- **Resume without starting over.** With the same pipeline configuration and selection, an unfinished run picks up its original list and skips postings that already reached an outcome. You can change the worker count when you resume.
- **Reuse saved answers.** Job Finder keeps one score per posting and rubric and [records what each score read](docs/judgment-freshness.md), so it can tell which scores are out of date without rebuilding them. Change one rubric and unrelated steps keep their results; the Inbox opens quickly after a restart, even with thousands of postings.

![Runs and Queue showing four workers processing postings in parallel as the counters and event log update](docs/screenshots/parallel-workers.gif)
*Four workers running the full pipeline. The counters distinguish new JEV answers from saved answers used again.*

Use **Refresh Run** on the same page to check postings for closures, reopenings and meaningful description changes. Closed postings leave the Inbox without losing their scores; a closed badge appears on saved or applied roles and in the archive.

### 4. Inspect the ranking

Scan the **Inbox** by score, star promising roles and archive the rest. Open any score to see the individual probabilities and ratings. Starred roles double as a test set when you tune a rubric.

Suppose a yes/no answer came back at **0.68** and your pass threshold was **0.70**. Lowering it to **0.65** changes how the app interprets that answer locally, without asking JEV again. If the old rule stopped the pipeline early, rerun the stopped postings to finish the remaining steps.

### 5. Review the application before submitting

Pair the [browser agent](skills/job-finder-apply/SKILL.md) with a one-time token and click **Apply**. The agent works in a visible browser, fills multi-step forms and drafts answers from your profile and job preferences. It treats résumé PDFs as files to upload, not as source material for answers.

**You review and submit the application.** Once you confirm submission, the agent sends an application receipt back to Job Finder and the role moves to **Applied**.

---

## Engineering & architecture decisions

### What happens when two workers pick up the same job?

Job Finder runs as a single app instance for one person, but several things can happen at once. A new posting can arrive while a batch is running, and you can open a live preview before either finishes.

I built [one pipeline engine](src/pipeline/engine.ts) for all three paths. If two requests target the same revision of a posting, they share the work. Stopping a batch doesn’t cancel an evaluation another caller still needs. If a corrected description arrives mid-flight, the old result can’t overwrite the new one.

SQLite keeps the original list of postings, the pipeline configuration and each outcome. The queue carries IDs rather than another copy of that state. See the [design decision](docs/adr/0004-pipeline-runs-and-shared-engine.md) and [tests for interruption, concurrency and recovery](test/functional/pipeline-runs.test.ts).

### Tooling decisions

| Area | Choice | Why |
| --- | --- | --- |
| Runtime | **Node >=26** (`node src/main.ts`) | Native TypeScript execution and built-in `node:sqlite` + `node:http` eliminate transpilers, ORMs, and server bundlers. |
| Storage | **Single SQLite DB (WAL mode)** + numbered migrations | Stores postings, scores and run history together without a separate database server ([ADR 0001](docs/adr/0001-runs-single-db-and-unique-prompt-resume.md)). |
| HTTP & realtime | **`find-my-way`**, **`ws`**, native SSE | HTTP routing, a WebSocket connection to the browser agent and server-sent events for live progress. |
| HTML extraction | **`linkedom`** + **`turndown`** | Benchmarked against Cheerio, unified/rehype, and `node-html-markdown` in [`research/html-parsing-and-markdown.md`](research/html-parsing-and-markdown.md); single DOM parse, no script execution, safe under deeply nested hostile markup. |
| Scoring engine | **TypeSafe JEV (`jev-1.14.0`)** | Pinned System 1 model for reproducible thresholds; per-job calls chosen over grouped calls after controlled experiments showed cross-job context shifted probabilities ([`docs/jev.md`](docs/jev.md)). |
| Frontend | **Vue 3** + **Vite** | Vite compiles the UI to static assets that Node serves directly in production. |
| Testing | **Vitest** + **`tap`** + **`light-my-request`** | Fast unit/UI tests plus in-process HTTP functional tests with throwing JEV stubs so tests never hit paid endpoints ([`docs/functional-tests.md`](docs/functional-tests.md)). |
| Browser agent skill | **Zero-dependency Node 24+ scripts** | Works across AI harnesses and OSes with no `npm install`; prefers native shared browser tools, falling back to `playwright-cli` or `vercel-labs/agent-browser`. |
| Production packaging | **Multi-stage `Dockerfile`** (`node:26-trixie-slim`) | Builds UI, prunes devDependencies, runs as non-root `node` user with `/data` volume. |

### Architecture boundaries

- **Core vs. external job sources:** Zero imports, submodules, or board-specific scrapers in the core repo. The HTTP ingestion contract is the sole coupling point.
- **Deterministic extraction vs. System 1 scoring:** Extraction is tested with synthetic ATS fixtures and runs without a model. Regular scoring consumes checked posting descriptions and optional structured metadata, not raw HTML.
- **Local rules vs. model inference:** JEV evaluates the questions. Job Finder applies pass thresholds and deal-breaker filters locally. If a changed answer becomes input to a later step, that step may need a new evaluation.
- **Untrusted external content:** Fetched job pages and employer application pages are treated as untrusted input—parsed without script execution, rendered safely, and explicitly defended against prompt injection in the browser-agent skill.
- **Privacy by default:** Personal data, job sources, and secrets stay outside Git (`.env`, `data/`, `private-sources/`), enforced locally by a git pre-commit denylist hook installed during worktree setup.

### CI/CD with GitHub Actions

[GitHub Actions](https://github.com/irae/job-finder/actions) runs unit, Vue and HTTP tests on pull requests and pushes to `main`, then type-checks the code and builds the production UI.

The last check starts a container from the production image and verifies that the app and its static assets return HTTP 200 with the expected content types. On `main`, the deployment step uses the exact commit that passed those checks.

The [functional tests](docs/functional-tests.md) exercise the HTTP API without paid JEV calls. They cover [resuming an interrupted batch](test/functional/pipeline-runs.test.ts) and [coordinating workers when JEV rate-limits requests](test/functional/jev-gate.test.ts).

---

## Built end-to-end with AI agents

I followed [Matt Pocock’s agent skills framework](https://github.com/mattpocock/skills) as closely as I could, with [adaptations for this project](docs/agents/workflow-adjustments.md). Here’s how I used it:

1. **Challenge the design before writing code.** I used grilling sessions to surface assumptions, modeled the domain in a shared glossary and checked technical choices against primary sources and small experiments.
2. **Compare working designs.** Claude, using Anthropic’s `frontend-design` skill, and OpenAI Codex built competing offline HTML prototypes. A separate design-taste critique pass challenged the strongest options before I committed to a Vue implementation.
3. **Split the work and review it from two angles.** Agents worked on independent tickets in parallel Git worktrees. Reviews covered two separate questions: did the change meet the spec, and did it meet the project’s engineering standards? I reviewed the work before merging.

### Where to inspect the engineering artifacts

- [`AGENTS.md`](AGENTS.md) — Core agent contract, engineering standards, and context pointers
- [`docs/agents/workflow-adjustments.md`](docs/agents/workflow-adjustments.md) — Every repo tweak to Matt Pocock's skills framework
- [`docs/agents/readme-writing.md`](docs/agents/readme-writing.md) — Rules keeping this README plain-English and separate from internal jargon
- [`GLOSSARY.md`](GLOSSARY.md) & [`docs/adr/0001-runs-single-db-and-unique-prompt-resume.md`](docs/adr/0001-runs-single-db-and-unique-prompt-resume.md) — Domain vocabulary and architecture decisions
- [`docs/job-ingestion.md`](docs/job-ingestion.md) — How a posting is fetched, checked, kept current and closed, with flow charts
- [`docs/jev.md`](docs/jev.md) & [`docs/pipeline.md`](docs/pipeline.md) — JEV scoring, the grouping experiment, pipeline configuration and resumable batch scoring runs
- [`research/`](research/) — Primary-source ATS, HTML parser, and extraction benchmarks
- [`skills/job-finder-apply/SKILL.md`](skills/job-finder-apply/SKILL.md) — Portable WebSocket Browser Agent skill

---

## Running it

See [`INSTALL.md`](INSTALL.md) for prerequisites, configuration (`~/.config/job-finder/config.json`, environment variables, and `TYPESAFE_API_KEY`), running locally with Node >=26 or Docker, submitting jobs to `POST /api/intake`, pairing the optional browser agent, and running the test suite.

---

## About the author

I’m **Irae Carvalho**, a staff full-stack engineer available for hire as of **December 2026**. If you’re building a product and want someone who can lead the technical decisions, coach engineers and still get into the code, I’d love to talk.

- **Email:** [irae@irae.pro.br](mailto:irae@irae.pro.br)
- **GitHub:** [github.com/irae](https://github.com/irae)
- **LinkedIn:** [linkedin.com/in/iraee](https://www.linkedin.com/in/iraee/)

---

## Note on terminology

This repository follows Matt Pocock's domain-modeling methodology and maintains canonical technical vocabulary in [`GLOSSARY.md`](GLOSSARY.md) for code, specifications, and architecture docs. This `README.md` is explicitly exempt from [`GLOSSARY.md`](GLOSSARY.md) and intentionally avoids internal jargon—for example, using **Scoring** where the codebase and glossary say **Judgment**. Do not assume terms in this README match canonical glossary definitions; consult [`GLOSSARY.md`](GLOSSARY.md) for technical work and [`docs/agents/readme-writing.md`](docs/agents/readme-writing.md) before editing this file.
