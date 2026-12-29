# Installing and Running Job Finder

## Prerequisites

- **Node.js 26 or newer** with npm, or **Docker**.
- A **`TYPESAFE_API_KEY`** from [TypeSafe](https://typesafe.ai/) to run the Description Check and produce a Final Score. Starting the app, editing Prompts and running tests don't require a key.

```bash
git clone https://github.com/irae/job-finder.git
cd job-finder
```

To try scoring, create a private `.env` file in the repository root with `TYPESAFE_API_KEY=your-key`. Replace `your-key` with your actual key. Never commit this file. You can also export `TYPESAFE_API_KEY` in your shell.

## Configuration & data directory

For a local Node installation, you can override the defaults in `~/.config/job-finder/config.json`. Skip this step to use port 3000 and the repository’s `data/` directory.

```json
{
  "dataDir": "/path/to/job-finder-data",
  "port": 3000,
  "maxClosedFetches": 3
}
```

Environment variables take precedence over the config file.

| Variable | Default | Purpose |
| --- | --- | --- |
| `JOB_FINDER_DATA_DIR` | `data` | Directory for `jobs.sqlite`, cached pages, `candidate-files/`, and `apply-proofs/` |
| `JOB_FINDER_PORT` | `3000` | HTTP server port |
| `JOB_FINDER_MAX_CLOSED_FETCHES` | `3` | Positive integer; how many fetches may find a Job Closed before Intake and Refresh Runs stop re-fetching it |
| `JOB_FINDER_HOST` | `127.0.0.1` | Bind address (`0.0.0.0` in Docker) |
| `JOB_FINDER_ENV` | `local` | Environment label shown in the sidebar |
| `TYPESAFE_API_KEY` | — | Bearer token for JEV System 1 scoring (the Node server reads the repo-root `.env` if the key isn't set) |

Run only one app instance per data directory. The UI and Intake have no app-level login. Keep the app on localhost or behind private network access controls.

## Run locally with Node

```bash
npm install
npm run build
npm start
```

Open `http://127.0.0.1:3000` (or your configured port). Database migrations apply automatically on startup.

For development with hot reload, run `npm run dev` **instead of** `npm start`. Vite serves both the UI and the API.

When upgrading from an Intake-first Pipeline, the old default YAML is replaced automatically. If you customized an Intake-first graph, the app keeps your YAML and disables the Pipeline until you update the graph on **Pipeline**. Make `fetch-page` the entry step, run `page-check` on a usable Job Page, and make `intake-check` the fallback. See the [fetch-first order](docs/pipeline.md#from-intake-to-a-description).

After this upgrade, run **Refresh Run** on **Runs / Queue** once with scope **All** and **Skip Jobs checked within the last** set to `0`. This populates missing Job Page baselines for matching legacy Jobs. It fetches live postings and can call JEV for meaningful changes.

## Run with Docker

```bash
docker build -t job-finder .
docker run --rm -p 127.0.0.1:3000:3000 \
  -v job-finder-data:/data \
  --env-file .env \
  job-finder
```

Open `http://127.0.0.1:3000`. For a different host port, change the first `3000` in the port mapping. If you exported your key, replace `--env-file .env` with `-e TYPESAFE_API_KEY`. Omit that line to run without a key.

The named volume keeps your data after the container stops. It is separate from the host’s `data/` directory. To reuse an existing directory, mount it at `/data` and make sure the container’s non-root `node` user can write to it.

## Configure the default Pipeline

A fresh install starts with the Pipeline disabled. To score your first Job, save three Prompts and assign each one to a step. This example looks for TypeScript backend work and needs no Profile.

1. Open **Judgment**. Use the empty draft for the first Prompt and **+ New Prompt** for each subsequent one.
2. Enter the **Title** from the table. Keep the default `<Job>` for the first two Prompts. For the third, click **Edit Markdown** under **Context template** and replace `<Job>` with `<Outlet>`.
3. Choose the question type, click **+ Add question**, and enter the **Instructions**.
4. For each **Rating**, fill in the first level, then click **+ Add level** and enter the second. A single level won't produce a numeric score.
5. Leave the other settings at their defaults and click **Save Prompt**. Repeat for each row.

| Title | Question type | Instructions | Levels (lowest first) |
| --- | --- | --- | --- |
| Demo Description Check | Yes / No | Does this text describe a job opening with at least one responsibility and one candidate requirement? Count synthetic examples and reject error pages and unrelated text. | — |
| Demo TypeScript Fit | Rating | How central is building TypeScript backend services to this Job? Use the responsibilities and requirements in the description. | Absent or incidental → A core responsibility |
| Demo Final Score | Rating | Rate this Job's overall fit for hands-on TypeScript backend work based on the TypeScript fit Judgment above. | Low fit → High fit |

On **Pipeline**, keep the default YAML. Under **Prompt bindings**, make these selections.

| Binding | Prompt |
| --- | --- |
| Description Check Prompt | Select **Demo Description Check** |
| scoring | Check **Demo TypeScript Fit** |
| Final Score Prompt | Select **Demo Final Score** |

Click **Save Pipeline** and check for **Enabled**. If a Prompt is missing, check its context, question type and level descriptions against the example. Use three different saved Prompts for these bindings. See [Pipeline](docs/pipeline.md) for details.

<a name="submit-jobs-via-the-ingestion-api"></a>

## Submit Jobs through the Intake API

In another terminal, run this example against the same port you opened in the browser. When the Pipeline is enabled, this sends the sample through JEV and can incur charges.

A Source posts a nonempty `jobs` array to `POST /api/intake`. Use lowercase ASCII letters, digits and hyphens for `source`. Each Job needs an HTTP(S) `url`, which identifies it across Sources.

```bash
curl --fail-with-body http://127.0.0.1:3000/api/intake \
  -H 'Content-Type: application/json' --data-binary @- <<'JSON'
{
  "source": "install-demo",
  "jobs": [
    {
      "url": "https://example.invalid/jobs/typescript-backend-engineer",
      "title": "TypeScript Backend Engineer (demo)",
      "company": "Example Co.",
      "description": "Example Co. is hiring a TypeScript Backend Engineer. You will build TypeScript APIs on Node.js, design SQL queries, and write automated tests. We require two years of TypeScript backend development and experience with relational databases. This is a full-time, remote role."
    }
  ]
}
JSON
```

Look for `created` in the response. Scoring runs in the background. Watch **Runs / Queue**, then reload **Inbox** with **Sort by** set to **Rating**. The demo Job should have a **Final Score** out of 100.

If the Job is missing after the Queue drains, turn on **Filters → Show jobs with incomplete data**. Open the Job title and choose **Debug** to inspect the Description Check and Final Score. The sample URL has no live Job Page, so scoring depends on the submitted description passing the check. If it failed both checks, look in the **Invalid** Job group on **Judgment**.

### If Jobs already arrived

Enabling the Pipeline doesn't replay earlier Jobs. Reposting the same URL with an unchanged description won't queue it again unless it is Closed and below the fetch cap, or it has neither a Description nor a cached Job Page.

Open **Runs / Queue**. **Not run**, **Incomplete** and **Stale** are checked by default. Clear the groups you don't want to score. Keep only **Not run** for Jobs that arrived before setup, or **Incomplete** to retry unfinished scoring. Check the Job count and estimated cost before clicking **Start Run** and confirming.

### Add Candidate documents when ready

On **Candidate**, choose **Profile** or **Candidate Preferences**, click **New**, enter a title and Markdown, then click **Save**. The first document of each kind goes into use automatically. Switch documents with **Use in Judgments**.

Add `<Profile>` or `<CandidatePreferences>` to a scoring Prompt's context and ask a question that uses it. [Included documents are sent to JEV](docs/jev.md#api-and-interpretation). Optional PDFs uploaded under **Candidate files** are for applications and don't affect scoring.

## Pair the optional Browser Agent

Choose a Job you intend to apply for. Clicking **Apply** on its detail page moves it from **Inbox** to **Started** immediately, even if you leave pairing unfinished.

1. With no agent connected, click **Apply** to open **Connect browser agent**.
2. Choose **Install skill** for a persistent listener or **Don't install skill** for a one-off run.
3. Click **Copy prompt** and paste it into your trusted Browser Agent. The prompt contains a single-use token valid for five minutes. If it expires, click **Refresh token** and copy the new prompt.

The agent exchanges the token for a 12-hour session. The [Browser Agent skill](skills/job-finder-apply/SKILL.md) requires Node.js 24 or newer on the agent's machine. The Browser Agent fills out the form in a visible browser and stops before submission for your review.

## Run tests & typecheck

Run these commands after `npm install`.

```bash
npm test
npm run typecheck
```
