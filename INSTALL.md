# Installing and Running Job Finder

## Prerequisites

- **Node.js `>= 26`** (or **Docker**)
- A **`TYPESAFE_API_KEY`** from TypeSafe for live JEV scoring (browsing, ingestion, description extraction, and all automated tests work without an API key)

## Configuration & data directory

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
| `JOB_FINDER_DATA_DIR` | `data` | Directory for `jobs.sqlite`, cached pages, `candidate-files/`, and `apply-proofs/` |
| `JOB_FINDER_PORT` | `3000` | HTTP server port |
| `JOB_FINDER_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `JOB_FINDER_ENV` | `local` | Environment label shown in the sidebar (`production` hides incomplete jobs by default) |
| `TYPESAFE_API_KEY` | — | Bearer token for JEV System 1 scoring (also loaded from `.env` in the repo root if present) |

Write your Profile and Candidate Preferences as Markdown on the **Candidate** screen. You can keep several of each; the one marked in use is what Judgments read. Upload optional resume PDFs from the **Candidate files** tab; they are stored in `<dataDir>/candidate-files/`.

## Run locally with Node

```bash
npm install
npm run build
TYPESAFE_API_KEY=your-key npm start
```

Open `http://127.0.0.1:3000`. Database migrations apply automatically on startup.

For frontend development with hot reload, run the API server (`npm start`) alongside the Vite dev server (`npm run dev`).

## Run with Docker

```bash
docker build -t job-finder .
docker run --rm -p 3000:3000 \
  -v "$(pwd)/data:/data" \
  -e TYPESAFE_API_KEY=your-key \
  job-finder
```

> Job Finder is designed for single-operator use on localhost or a private network; put it behind your own network access controls if you host it remotely.

## Submit jobs via the ingestion API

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

## Pair the optional Browser Agent

Install or point your AI coding/browser agent at [`skills/job-finder-apply/SKILL.md`](skills/job-finder-apply/SKILL.md) with `JOB_FINDER_URL=http://127.0.0.1:3000`. When the agent connects, a 6-digit pairing code appears in the bottom-left sidebar; pass it to the agent to authorize a 12-hour session.

## Run tests & typecheck

```bash
npm test
npm run typecheck
```
