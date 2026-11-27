# Job Finder

**A self-hosted job-triage workbench powered by calibrated System 1 scoring and an interactive AI browser agent—built end-to-end by orchestrating AI agents with real software engineering discipline.**

Job Finder takes raw job postings from whatever external collectors you prefer, deterministically extracts clean descriptions from ATS APIs and web pages, scores every opening against your profile and preferences using **JEV** (a System 1 decision model by [TypeSafe](https://typesafe.ai/)), lets you triage roles like an email Inbox, and hands off shortlisted roles to a human-in-the-loop AI browser agent that fills application forms for your review.

> **Built by Irae Carvalho** — available for hire starting **December 2026**. See [About the author](#about-the-author) for contact links, or jump straight to [Built end-to-end with AI agents](#built-end-to-end-with-ai-agents) to inspect how this codebase was engineered.

---

## Why this project is worth a look

Job Finder is a real daily-use product, not a prompt wrapper or weekend scaffold. A few things that set it apart:

- **First System 1 scoring project (JEV, not free-form LLM prose):** Instead of asking a generative LLM to summarize roles and hallucinate scores, Job Finder calls JEV (`jev-1.14.0`) for calibrated Yes/No probabilities, ordered ratings, and single-choice classifications. Pass thresholds and deal-breakers evaluate locally, so tweaking a cutoff re-ranks the entire Inbox in milliseconds with zero extra API calls.
- **Deliberately lean runtime stack:** Node 26 native TypeScript execution (no server build step), built-in `node:http` and `node:sqlite` in WAL mode with 13 numbered migrations, Vue 3, only 9 runtime dependencies, and a multi-stage Docker image that boots in seconds.
- **Hard architectural boundaries:** Job discovery lives completely outside the app behind one HTTP ingestion endpoint (`POST /api/intake`). Description extraction runs deterministically across major ATS APIs and structured HTML for zero model tokens. Automated form filling runs out-of-process via a zero-dependency WebSocket agent skill with 6-digit OTP pairing, PDF-only resume sync, and a strict stop-before-submit guardrail.
- **Adversarial multi-model design rounds:** Before writing Vue components, competing offline HTML prototypes were generated across distinct models and skill profiles—Claude with Anthropic's `frontend-design` skill, OpenAI Codex, and a dedicated design-taste critique pass—then compared head-to-head and stripped of bloat before implementation.
- **Structured multi-agent delivery & CI/CD:** Built using coordinated agents (coordinators, spec-managers, parallel git-worktree implementers, two-axis Spec + Standards reviewers, and a dedicated fixer), backed by 40+ unit, functional, and script test suites plus automated Docker verification and deployment on a private Forgejo instance (the project's main tracker is a private Forgejo, treated as public, not GitHub).

---

## Screenshots

![Job Finder Inbox showing roles ranked by overall score, scoring tags, deal-breaker filter, and sidebar counts](docs/screenshots/inbox.png)
*The Inbox: roles ranked by overall score with compact scoring tags, deal-breaker filtering, Unread/Starred/Applied/Archived views, and live run or browser-agent status in the sidebar.*

![Job detail view showing extracted posting description, per-question JEV scores, and the Apply action](docs/screenshots/job-detail.png)
*Job detail: cached posting description alongside compact or detailed JEV score breakdowns (with raw probabilities and thresholds) and one-click handoff to the connected browser agent.*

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
│  1. Deterministic Fetch & Extract                                       │
│     ATS APIs (Greenhouse, Lever, Ashby, Workday, …) + JSON-LD + DOM     │
│     → cached raw pages on disk + clean Markdown in SQLite (0 LLM cost)  │
│                                                                         │
│  2. System 1 Scoring with JEV (jev-1.14.0)                              │
│     User-authored rubrics + your profile & preferences                  │
│     → SHA-256 content-addressed reuse + resumable batch runs            │
│     → local pass thresholds & deal-breaker evaluation                   │
│                                                                         │
│  3. Mailbox-Style Inbox Triage                                          │
│     Unread / Read / Starred / Applied / Archived (never delete)         │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │  WebSocket (/api/agent/ws) + 6-digit OTP
                                ▼
External Browser Agent (skills/job-finder-apply/, zero npm dependencies)
  → fills forms in a visible browser → stops before Submit → posts receipt
```

### 1. Job sources live outside the app

Finding job postings—whether through custom crawlers, search APIs, manual browsing, or private scripts—is intentionally outside Job Finder. The app knows nothing about any specific job board or search strategy. Any external collector simply submits batches of posting URLs (and optional structured metadata like title, company, salary, or locations) to `POST /api/intake`.

Identical resubmissions update only the last-seen timestamp without triggering refetches or re-scoring; changed submissions update metadata and mark only affected rubrics stale.

### 2. Deterministic description extraction

Rather than paying LLM tokens to scrape or summarize postings, Job Finder backfills cached job postings over plain HTTP and public ATS APIs—with dedicated handlers for Greenhouse, Lever, Ashby, Workable, SmartRecruiters, Workday, BambooHR, Dover, and Oracle, falling back to `JobPosting` JSON-LD and guarded semantic DOM extraction via `linkedom` and `turndown`.

Raw responses stay on disk and extracted Markdown is stored in SQLite, so you can rewrite your scoring rubrics or update your profile and re-score hundreds of jobs without hitting employer servers again. Postings that yield no usable description are flagged and kept out of scoring and normal triage lists.

### 3. Calibrated System 1 scoring with JEV

You define your own scoring rubrics—a Markdown context template (using `<Job>`, `<JobMetadata>`, `<Profile>`, and `<CandidatePreferences>` placeholders) paired with an ordered list of typed questions:

- **Yes / No (`noul`):** Returns a calibrated probability from `0` to `1`. You set a pass threshold locally (default `0.70`) and optionally mark a `No` as a **deal-breaker**. Adjusting thresholds or deal-breaker flags re-evaluates saved answers instantaneously with no API call.
- **Rating (`score`):** Scores a posting along ordered levels you write (for example, role fit or compensation alignment) and rolls into each job's overall ranking score.
- **Single choice (`choice`):** Classifies a posting into named categories (for example, primary stack or role focus) with per-option probabilities.

Every score is cached under a SHA-256 digest of the pinned model (`jev-1.14.0`), template, rendered context, and questions. Live previews, starred-job tuning batches, single-job click-to-score, and full Inbox batch scoring runs all share the same cache. Long batch runs stream live progress over SSE, pause cleanly on HTTP 429 rate limits, and auto-resume from the exact stopping point without duplicating calls.

### 4. Mailbox-style Inbox triage

Every active job lands in the **Inbox**, ranked by overall score. Triage works like an email client:

- **Unread / Read** tracking that only changes when you inspect or mark a job.
- **Starred** roles double as your tuning set when iterating on scoring rubrics.
- **Hide deal-breakers** toggles visibility without archiving or mutating data.
- **Compact vs. Detailed inspection** switches between scannable row tags and full probability distributions, model versions, and raw context payloads.
- **One-click Archive** removes noise from the Inbox without ever hard-deleting records.

### 5. Human-in-the-loop Browser Agent apply flow

When you are ready to apply, Job Finder pairs with an external AI browser agent using the bundled portable skill in [`skills/job-finder-apply/`](skills/job-finder-apply/SKILL.md):

1. The agent connects over WebSocket and completes an interactive **6-digit OTP handshake** shown in the sidebar, receiving a persisted 12-hour Bearer token.
2. It syncs your resume PDFs once per session strictly as upload file paths (with a guardrail never to read or parse PDF contents).
3. Clicking **Apply** on a job sends the stripped posting details plus your profile and preferences Markdown over WebSocket.
4. The agent opens the posting in a visible shared browser session, fills multi-step forms and drafts tailored answers grounded in your profile, **stops before the final Submit button** for your review, and—once you confirm submission—posts a JSON application receipt back to mark the job **Applied**.

---

## Engineering & architecture decisions

### Tooling decisions

Every dependency and runtime choice was weighed for operational simplicity, fast feedback loops, and low maintenance surface:

| Area | Choice | Why |
| --- | --- | --- |
| Runtime | **Node >=26** (`node src/main.ts`) | Native TypeScript execution and built-in `node:sqlite` + `node:http` eliminate transpilers, ORMs, and server bundlers. |
| Storage | **Single SQLite DB (WAL mode)** + 13 numbered migrations | Atomic transactions across jobs, scores, and run telemetry; direct SQL joins; trivial backups ([ADR 0001](docs/adr/0001-runs-single-db-and-unique-prompt-resume.md)). |
| HTTP & realtime | **`find-my-way`**, **`ws`**, native SSE | Minimal routing, WebSocket agent bridge, and server-sent events for live runs with zero framework bloat. |
| HTML extraction | **`linkedom`** + **`turndown`** | Benchmarked against Cheerio, unified/rehype, and `node-html-markdown` in [`research/html-parsing-and-markdown.md`](research/html-parsing-and-markdown.md); single DOM parse, no script execution, safe under deeply nested hostile markup. |
| Scoring engine | **TypeSafe JEV (`jev-1.14.0`)** | Pinned System 1 model for reproducible thresholds; per-job calls chosen over grouped calls after controlled experiments showed cross-job context shifted probabilities ([`docs/jev.md`](docs/jev.md)). |
| Frontend | **Vue 3** + **Vite** | Clean reactive UI compiled to static assets served directly by Node in production; 9 total runtime packages across server + client. |
| Testing | **Vitest** + **`tap`** + **`light-my-request`** | Fast unit/UI tests plus in-process HTTP functional tests with throwing JEV stubs so tests never hit paid endpoints ([`docs/functional-tests.md`](docs/functional-tests.md)). |
| Browser agent skill | **Zero-dependency Node 24+ scripts** | Works across AI harnesses and OSes with no `npm install`; prefers native shared browser tools, falling back to `playwright-cli` or `vercel-labs/agent-browser`. |
| Production packaging | **Multi-stage `Dockerfile`** (`node:26-trixie-slim`) | Builds UI, prunes devDependencies, runs as non-root `node` user with `/data` volume. |

### Architecture boundaries

- **Core vs. external job sources:** Zero imports, submodules, or board-specific scrapers in the core repo. The HTTP ingestion contract is the sole coupling point.
- **Deterministic extraction vs. System 1 scoring:** Extraction is audited and tested with synthetic ATS fixtures before any model is called. Scoring consumes only cached posting descriptions and optional structured metadata—never unverified raw HTML.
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

Rather than prompting a single agent to "build a job board", every meaningful feature went through a structured pipeline with explicit roles and isolation boundaries:

1. **Relentless grilling & domain modeling:** Requirements are stress-tested in structured design-tree rounds before writing specs. Domain concepts are sharpened and locked in [`GLOSSARY.md`](GLOSSARY.md) and irreversible architectural trade-offs are recorded as ADRs under [`docs/adr/`](docs/adr/).
2. **Primary-source research before code:** Uncertain technical questions—ATS API behavior, HTML-to-Markdown libraries, extraction coverage on real cached pages, and JEV batching accuracy—are investigated first and captured under [`research/`](research/) and [`docs/jev.md`](docs/jev.md).
3. **Adversarial multi-model UI design rounds:** Before committing to a UI architecture, I ran competing design rounds using offline, self-contained HTML prototypes across different models and skill setups:
   - Early Inbox and job-list layouts were prototyped in parallel on the same job data by **Claude** (intentionally kept lean—paired only with Anthropic's `frontend-design` skill to leverage its native design sense), **OpenAI Codex** (similarly minimal), and a third competing agent run, then compared side by side in a browser.
   - The scoring-rubric editor went through dedicated competing prototype iterations with Codex.
   - A separate **design-taste agent profile** then took the prior winners, ruthlessly critiqued and cut exaggerated UI (redundant rank numbers, invented prose summaries, superfluous badges, CDN dependencies), and produced two offline prototypes—one for current features and one for the target MVP—plus a written decision report before Vue implementation began.
4. **Specs, ticket waves, and isolated git worktrees:** Approved specs are broken into ordered build tickets. A **coordinator** plans and reviews on `main`; a **spec-manager** owns the feature's integration worktree and dispatches **implementers** into isolated ticket worktrees for parallel waves, merging finished branches unsquashed into the integration branch and recycling worktrees cleanly.
5. **Independent two-axis code review & fresh fixer:** Completed feature branches go through parallel **Spec** (does it match every requirement?) and **Standards** (does it honor repo guardrails and tests?) reviews in isolated worktrees. A single fresh fixer resolves findings on the integration branch before opening a PR, verifying CI, running a read-only browser smoke check after merge, and cleaning up all worktrees.

### Where to inspect the engineering artifacts

- [`AGENTS.md`](AGENTS.md) — Core agent contract, engineering standards, and context pointers
- [`docs/agents/workflow-adjustments.md`](docs/agents/workflow-adjustments.md) — Every repo tweak to Matt Pocock's skills framework
- [`docs/agents/readme-writing.md`](docs/agents/readme-writing.md) — Rules keeping this README plain-English and separate from internal jargon
- [`GLOSSARY.md`](GLOSSARY.md) & [`docs/adr/0001-runs-single-db-and-unique-prompt-resume.md`](docs/adr/0001-runs-single-db-and-unique-prompt-resume.md) — Domain vocabulary and architecture decisions
- [`docs/jev.md`](docs/jev.md) & [`docs/description-fetching.md`](docs/description-fetching.md) — JEV System 1 contract, cost/accuracy experiments, and fetch semantics
- [`research/`](research/) — Primary-source ATS, HTML parser, and extraction benchmarks
- [`skills/job-finder-apply/SKILL.md`](skills/job-finder-apply/SKILL.md) — Portable WebSocket Browser Agent skill

---

## Running it

### Prerequisites

- **Node.js `>= 26`** (or **Docker**)
- A **`TYPESAFE_API_KEY`** from TypeSafe if you want live JEV scoring (browsing, ingestion, description extraction, and all automated tests work without an API key)

### Configuration & data directory

Job Finder reads optional flat JSON config from `~/.config/job-finder/config.json`:

```json
{
  "dataDir": "/path/to/job-finder-data",
  "port": 3000
}
```

Environment variables override config values:

| Variable | Default | Purpose |
| --- | --- | --- |
| `JOB_FINDER_DATA_DIR` | `data` | Directory for `jobs.sqlite`, cached pages, `profile/`, `preferences.md`, and `apply-proofs/` |
| `JOB_FINDER_PORT` | `3000` | HTTP server port |
| `JOB_FINDER_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `JOB_FINDER_ENV` | `local` | Environment label shown in the sidebar (`production` hides incomplete jobs by default) |
| `TYPESAFE_API_KEY` | — | Bearer token for JEV System 1 scoring (also loaded from `.env` in the repo root if present) |

Place your personal Markdown profile and optional resume PDFs under `<dataDir>/profile/`, and your job preferences Markdown at `<dataDir>/preferences.md` (or inside `profile/` and select it in the **Candidate** screen).

### Run locally with Node

```bash
npm install
npm run build
TYPESAFE_API_KEY=your-key npm start
```

Open `http://127.0.0.1:3000`. Database migrations apply automatically on startup.

For frontend development with hot reload, run the API server (`npm start`) alongside the Vite dev server (`npm run dev`).

### Run with Docker

```bash
docker build -t job-finder .
docker run --rm -p 3000:3000 \
  -v "$(pwd)/data:/data" \
  -e TYPESAFE_API_KEY=your-key \
  job-finder
```

> Job Finder is designed for single-operator use on localhost or a private network; put it behind your own network access controls if you host it remotely.

### Submit jobs via the ingestion API

Any external collector posts batches to `POST /api/intake` (`source` accepts lowercase ASCII letters, digits, and hyphens):

```bash
curl -X POST http://127.0.0.1:3000/api/intake \
  -H 'content-type: application/json' \
  -d '{
    "source": "my-collector",
    "jobs": [
      {
        "url": "https://example.com/jobs/senior-engineer",
        "title": "Senior Engineer",
        "company": "Example Co."
      }
    ]
  }'
```

### Pair the optional Browser Agent

Install or point your AI coding/browser agent at [`skills/job-finder-apply/SKILL.md`](skills/job-finder-apply/SKILL.md) with `JOB_FINDER_URL=http://127.0.0.1:3000`. When the agent connects, a 6-digit pairing code appears in the bottom-left sidebar; pass it to the agent to authorize a 12-hour session.

### Run tests & typecheck

```bash
npm test
npm run typecheck
```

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
