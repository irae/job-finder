# Job Finder

**A self-hosted job-triage workbench powered by calibrated System 1 scoring and an interactive AI browser agent—built end-to-end by orchestrating AI agents with real software engineering discipline.**

Job Finder takes raw job postings from whatever external collectors you prefer, deterministically extracts clean descriptions from ATS APIs and web pages, scores every opening against your profile and preferences using **JEV** (a System 1 decision model by [TypeSafe](https://typesafe.ai/)), lets you triage roles like an email Inbox, and hands off shortlisted roles to a human-in-the-loop AI browser agent that fills application forms for your review.

> **Built by Irae Carvalho** — available for hire starting **December 2026**. See [About the author](#about-the-author) for contact links, or jump straight to [Built end-to-end with AI agents](#built-end-to-end-with-ai-agents) to inspect how this codebase was engineered.

---

## Why this project is worth a look

Job Finder is a real daily-use product, not a prompt wrapper or weekend scaffold:

- **First System 1 scoring project:** Calls JEV (`jev-1.14.0`) for calibrated probabilities, ratings, and categories—not LLM prose—with instant local threshold and deal-breaker re-ranking.
- **Lean runtime stack:** Node 26 native TypeScript, built-in `node:http` and `node:sqlite` (WAL), Vue 3, 9 runtime dependencies, Dockerized.
- **Hard architectural boundaries:** External collectors behind `POST /api/intake`, zero-token deterministic extraction, and an out-of-process WebSocket browser agent (short-lived token pairing, never auto-submits).
- **Adversarial multi-model UI design:** Competing offline HTML prototypes across Claude (`frontend-design`), Codex, and a design-taste critique pass before writing Vue.
- **Multi-agent delivery & CI/CD:** Coordinated agent workflow with 40+ test suites, Docker smoke tests, and automated deploy on a private Forgejo (the project's main tracker is a private Forgejo, treated as public, not GitHub).

---

## Screenshots

![Job Finder Inbox showing roles ranked by overall score, compact scoring tags, rating gauges, deal-breaker filter, and triage sidebar](docs/screenshots/inbox.png)
*The Inbox: roles ranked by overall score with compact scoring tags, rating gauges, deal-breaker filtering, and Unread/Starred/Started/Applied/Archived views.*

![Detailed scoring view showing per-question JEV probabilities, confidence scores, rating levels, and pass thresholds](docs/screenshots/job-detail.png)
*Detailed scoring: inspect per-question JEV probability distributions, confidence scores, and pass thresholds.*

---

## How it works

Job Finder separates job discovery from job triage so the core stays clean, private, and reusable:

```text
External job sources (your scripts, crawlers, search agents, or manual links)
        │
        ▼  POST /api/intake  (exact-URL dedupe + per-source JSON backup)
┌─────────────────────────────────────────────────────────────────────────┐
│ Job Finder Core (Node 26 + SQLite WAL + Vue 3)                          │
│                                                                         │
│  1. Background description check                                        │
│     Check submitted text first; fetch and extract the page if needed    │
│     → checked description for scoring                                   │
│                                                                         │
│  2. System 1 Scoring with JEV (jev-1.14.0)                              │
│     User-authored rubrics + your profile & preferences                  │
│     → SHA-256 content-addressed reuse + resumable batch runs            │
│     → local pass thresholds & deal-breaker evaluation                   │
│                                                                         │
│  3. Mailbox-Style Inbox Triage                                          │
│     Unread / Read / Starred / Started / Applied / Archived              │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │  WebSocket (/api/agent/ws) + one-time token
                                ▼
External Browser Agent (skills/job-finder-apply/, zero npm dependencies)
  → fills forms in a visible browser → stops before Submit → posts receipt
```

### 1. Job sources live outside the app

Finding job postings—whether through custom crawlers, search APIs, manual browsing, or private scripts—is intentionally outside Job Finder. The app knows nothing about any specific job board or search strategy. Any external collector simply submits batches of posting URLs (and optional structured metadata like title, company, salary, or locations) to `POST /api/intake`.

Resubmissions with unchanged description text skip the background description check. If the submitted text changes, the app checks it again. Stored scores become stale when the inputs to their rubric change.

### 2. Deterministic description extraction

Choose a yes/no scoring rubric to check whether submitted text describes a usable job posting. The check runs in the background. If the submission has no usable text, Job Finder fetches the page over plain HTTP or a public ATS API and extracts the description without a model, using `JobPosting` JSON-LD or guarded DOM extraction when needed. The same rubric checks the extracted text. Postings without a passing description are kept out of regular scoring.

### 3. Calibrated System 1 scoring with JEV

You define your own scoring rubrics—a Markdown context template (using `<Job>`, `<JobMetadata>`, `<Profile>`, and `<CandidatePreferences>` placeholders) paired with an ordered list of typed questions:

- **Yes / No (`noul`):** Returns a calibrated probability from `0` to `1`. You set a pass threshold locally (default `0.70`) and optionally mark a `No` as a **deal-breaker**. Adjusting thresholds or deal-breaker flags re-evaluates saved answers instantaneously with no API call.
- **Rating (`score`):** Scores a posting along ordered levels you write (for example, role fit or compensation alignment) and rolls into each job's overall ranking score.
- **Single choice (`choice`):** Classifies a posting into named categories (for example, primary stack or role focus) with per-option probabilities.

Deterministic hashing caches scores accurately across previews, single clicks, and resumable SSE batch runs.

### 4. Mailbox-style Inbox triage

Every active job lands in the **Inbox**, ranked by overall score. Triage works like an email client:

- **Unread / Read** tracking that only changes when you inspect or mark a job.
- **Starred** roles double as your tuning set when iterating on scoring rubrics.
- **Hide deal-breakers** toggles visibility without archiving or mutating data.
- **Compact vs. Detailed inspection** switches between scannable row tags and per-question probabilities and ratings. A separate Debug view shows which description passed and how the overall score was judged.
- **One-click Archive** removes noise from the Inbox without ever hard-deleting records.

### 5. Human-in-the-loop Browser Agent apply flow

When you are ready to apply, Job Finder pairs with an external AI browser agent using the bundled portable skill in [`skills/job-finder-apply/`](skills/job-finder-apply/SKILL.md):

1. In the inline Apply panel, copy a one-time pairing token and give it to the agent. The agent exchanges it over REST for a persisted 12-hour Bearer token, then connects over WebSocket.
2. It syncs your resume PDFs and your profile and job preferences documents to local files, deleting any you removed; PDFs are used strictly as upload file paths (with a guardrail never to read or parse PDF contents).
3. Clicking **Apply** marks the job **Started**. If an agent is connected, the app sends stripped posting details and your current files and documents over WebSocket; if offline, the inline panel offers pairing and the Started job can be recovered later.
4. The agent opens the posting in a visible shared browser session, fills multi-step forms and drafts tailored answers grounded in your profile, **stops before the final Submit button** for your review, and—once you confirm submission—posts a JSON application receipt back to mark the job **Applied**.

---

## Engineered with affordances to become a product

Job Finder is built for a single operator today, but its boundaries are shaped so it could evolve into a multi-user product without a rewrite:

- **Single-user storage pragmatism:** Keeping everything in one SQLite database (WAL mode, numbered migrations) is a deliberate trade-off—right now the value is in the software, not the infrastructure. A production multi-user deployment would move to a dedicated database server.
- **Multi-rubric data separation & multi-level caching:** Running multiple scoring rubrics side by side lets job-only scoring stay separate from candidate-specific fit. Although not enforced by the system today, a job posting is identical for every candidate, so job-level scores can be computed once and shared across users while only candidate-fit rubrics run per user.
- **Closed internal Scoring UI:** In a multi-user product, the Scoring editor and the detailed probability debug view shown above would stay closed as an internal product-tuning console rather than an end-user screen.

---

## Engineering & architecture decisions

### Tooling decisions

Every dependency and runtime choice was weighed for operational simplicity, fast feedback loops, and low maintenance surface:

| Area | Choice | Why |
| --- | --- | --- |
| Runtime | **Node >=26** (`node src/main.ts`) | Native TypeScript execution and built-in `node:sqlite` + `node:http` eliminate transpilers, ORMs, and server bundlers. |
| Storage | **Single SQLite DB (WAL mode)** + numbered migrations | Atomic transactions across jobs, scores, and run telemetry with zero operational overhead ([ADR 0001](docs/adr/0001-runs-single-db-and-unique-prompt-resume.md)). |
| HTTP & realtime | **`find-my-way`**, **`ws`**, native SSE | Minimal routing, WebSocket agent bridge, and server-sent events for live runs with zero framework bloat. |
| HTML extraction | **`linkedom`** + **`turndown`** | Benchmarked against Cheerio, unified/rehype, and `node-html-markdown` in [`research/html-parsing-and-markdown.md`](research/html-parsing-and-markdown.md); single DOM parse, no script execution, safe under deeply nested hostile markup. |
| Scoring engine | **TypeSafe JEV (`jev-1.14.0`)** | Pinned System 1 model for reproducible thresholds; per-job calls chosen over grouped calls after controlled experiments showed cross-job context shifted probabilities ([`docs/jev.md`](docs/jev.md)). |
| Frontend | **Vue 3** + **Vite** | Clean reactive UI compiled to static assets served directly by Node in production; 9 total runtime packages across server + client. |
| Testing | **Vitest** + **`tap`** + **`light-my-request`** | Fast unit/UI tests plus in-process HTTP functional tests with throwing JEV stubs so tests never hit paid endpoints ([`docs/functional-tests.md`](docs/functional-tests.md)). |
| Browser agent skill | **Zero-dependency Node 24+ scripts** | Works across AI harnesses and OSes with no `npm install`; prefers native shared browser tools, falling back to `playwright-cli` or `vercel-labs/agent-browser`. |
| Production packaging | **Multi-stage `Dockerfile`** (`node:26-trixie-slim`) | Builds UI, prunes devDependencies, runs as non-root `node` user with `/data` volume. |

### Architecture boundaries

- **Core vs. external job sources:** Zero imports, submodules, or board-specific scrapers in the core repo. The HTTP ingestion contract is the sole coupling point.
- **Deterministic extraction vs. System 1 scoring:** Extraction is tested with synthetic ATS fixtures and runs without a model. Regular scoring consumes checked posting descriptions and optional structured metadata, not raw HTML.
- **Local policy vs. model inference:** JEV returns raw probabilities and scores; pass thresholds, deal-breaker filtering, and final ranking are pure local reads over stored answers.
- **Untrusted external content:** Fetched job pages and employer application pages are treated as untrusted input—parsed without script execution, rendered safely, and explicitly defended against prompt injection in the browser-agent skill.
- **Privacy by default:** Personal data, job sources, and secrets stay outside Git (`.env`, `data/`, `private-sources/`), enforced locally by a git pre-commit denylist hook installed during worktree setup.

### CI/CD & verification

Every pull request and `main` push runs automated verification on a self-hosted Forgejo runner (the project's main tracker is a private Forgejo, treated as public, not GitHub):

- **Verify pipeline ([`.forgejo/workflows/verify.yml`](.forgejo/workflows/verify.yml)):** Installs dependencies with `npm ci`, runs shell tests for worktree setup and tracker helpers, runs the Vitest unit & Vue UI suites, runs the `tap` + `light-my-request` HTTP functional suite, runs `vue-tsc` typechecking, runs the Vite production build, then **builds the real Docker image, starts a live container, and asserts HTTP 200 + Content-Types on the served app and static assets**.
- **Deploy pipeline ([`.forgejo/workflows/verify-and-deploy.yml`](.forgejo/workflows/verify-and-deploy.yml)):** On `main`, chains directly off `verify` and triggers production deployment of the exact tested commit SHA.

---

## Built end-to-end with AI agents

This repository is also a public artifact of how I design, direct, and verify AI-agent software development from first idea to deployed production code.

### Methodology & credit

I followed **Matt Pocock's** agent skills framework as closely as I could—see [https://github.com/mattpocock/skills](https://github.com/mattpocock/skills)—and adapted it where needed for a self-hosted private Forgejo workflow (the project's main tracker is a private Forgejo, treated as public, not GitHub) and multi-agent git worktrees. All repo-specific adjustments to that framework are collected in [`docs/agents/workflow-adjustments.md`](docs/agents/workflow-adjustments.md).

### How work moves from idea to `main`

Day-to-day delivery follows Matt Pocock's skills framework plus the repo-specific rules in [`docs/agents/workflow-adjustments.md`](docs/agents/workflow-adjustments.md). On top of that baseline, the UI was shaped through **adversarial multi-model design rounds** using offline, self-contained HTML prototypes: **Claude** (kept minimal with Anthropic's `frontend-design` skill), **OpenAI Codex** (similarly minimal), and a dedicated **design-taste agent profile** that critiqued earlier winners, stripped exaggerated UI, and produced `now` and `full` prototypes before Vue implementation began.

### Where to inspect the engineering artifacts

- [`AGENTS.md`](AGENTS.md) — Core agent contract, engineering standards, and context pointers
- [`docs/agents/workflow-adjustments.md`](docs/agents/workflow-adjustments.md) — Every repo tweak to Matt Pocock's skills framework
- [`docs/agents/readme-writing.md`](docs/agents/readme-writing.md) — Rules keeping this README plain-English and separate from internal jargon
- [`GLOSSARY.md`](GLOSSARY.md) & [`docs/adr/0001-runs-single-db-and-unique-prompt-resume.md`](docs/adr/0001-runs-single-db-and-unique-prompt-resume.md) — Domain vocabulary and architecture decisions
- [`docs/jev.md`](docs/jev.md) & [`docs/pipeline.md`](docs/pipeline.md) — JEV System 1 contract, cost/accuracy experiments, and background description checks
- [`research/`](research/) — Primary-source ATS, HTML parser, and extraction benchmarks
- [`skills/job-finder-apply/SKILL.md`](skills/job-finder-apply/SKILL.md) — Portable WebSocket Browser Agent skill

---

## Running it

See [`INSTALL.md`](INSTALL.md) for prerequisites, configuration (`~/.config/job-finder/config.json`, environment variables, and `TYPESAFE_API_KEY`), running locally with Node >=26 or Docker, submitting jobs to `POST /api/intake`, pairing the optional browser agent, and running the test suite.

---

## Development & GitHub snapshots

Active development happens on a self-hosted private Forgejo instance (the project's main tracker is a private Forgejo, treated as public, not GitHub). For now, **GitHub receives snapshots of `main` only**, and GitHub issues and pull requests are not monitored.

---

## About the author

Built by **Irae Carvalho** — available for hire starting **December 2026**.

If you are looking for an engineer who can take products from ambiguous problem statements to clean, tested production systems—and lead AI agent workflows end-to-end with real rigor—let's talk:

- **Email:** [irae@irae.pro.br](mailto:irae@irae.pro.br)
- **GitHub:** [github.com/irae](https://github.com/irae)
- **LinkedIn:** [linkedin.com/in/iraee](https://www.linkedin.com/in/iraee/)

---

## Note on terminology

This repository follows Matt Pocock's domain-modeling methodology and maintains canonical technical vocabulary in [`GLOSSARY.md`](GLOSSARY.md) for code, specifications, and architecture docs. This `README.md` is explicitly exempt from [`GLOSSARY.md`](GLOSSARY.md) and intentionally avoids internal jargon—for example, using **Scoring** where the codebase and glossary say **Judgment**. Do not assume terms in this README match canonical glossary definitions; consult [`GLOSSARY.md`](GLOSSARY.md) for technical work and [`docs/agents/readme-writing.md`](docs/agents/readme-writing.md) before editing this file.
