**Environment check.** Before doing any work, verify that `grilling` is listed in your context. If it is missing and you were not told to skip the check, stop and tell the maintainer.

# Job Finder

Open-source core that triages job openings: it takes Jobs in through Intake and does everything after that (fetching Job Pages, Judgments, the Inbox). Vocabulary is in [GLOSSARY.md](GLOSSARY.md).

**Low stakes.** This is a personal, low-stakes app: plan short cycles, build the simplest thing that works, and accept rough architecture early; patch it later.

**Session start.** Run `scripts/setup-worktree.sh` and follow what it prints. When your task names an issue or a ticket, add its branch: `scripts/setup-worktree.sh <type>-<id>/<mnemonic>`, or `scripts/setup-worktree.sh <type>-<id>.<NN>/<mnemonic>` for a ticket.

**Coordinators, spec-managers and implementers.**
- A **coordinator** plans, grills, reviews and launches agents on the `main` checkout, and commits there freely.
- A **spec-manager** builds one spec after `/to-tickets` (see Building a spec). It owns the issue's two worktrees: the app worktree on `<type>-<id>/<mnemonic>`, the integration branch, and its nested `.tracker/` on `tracker-<id>/<mnemonic>`.
- An **implementer** writes the code for one issue in those two worktrees, or for one ticket in a ticket worktree on `<type>-<id>.<NN>/<mnemonic>`; a second agent on the same ticket adds `-b`, then `-c`. Ticket worktrees get a read-only `.tracker/` snapshot; tracker changes go in the done reply.
- The session-start script sets up every one of these worktrees. Remove any finished issue or ticket worktree with `scripts/remove-worktree.sh <worktree>` (run from `main` or the parent worktree); never remove `main` or its locked `.tracker/` checkout. `docs/agents/issue-tracker.md` covers review, merge and cleanup. Other additional worktrees require maintainer approval. A PR is complete once both issue branches are merged after review and every issue and ticket worktree is removed.

**Development and testing.** Prefer a private copy of production data for local testing, including subagent runs; use synthetic data when a copy is unavailable or a targeted fixture is more useful. Set `JOB_FINDER_DATA_DIR` explicitly to the isolated copy or fixture directory before starting the app for testing: the worktree’s `data/` points to shared data. Keep production copies out of git; use synthetic data for committed fixtures.

**App review.** After verification, stop the test servers you started. Leave one localhost app instance running on an available custom port (`JOB_FINDER_PORT`), reading the configured real database rather than test data or a snapshot. Verify the review URL in a browser and share it with the maintainer. Ask before connecting if startup would migrate or otherwise modify live records; run write checks only on isolated test data.

**After a merge.** On `main`, run `npm install`, start the dev server against the live data (startup applies pending migrations), and open the Inbox once with `playwright-cli` as a smoke test. Run any one-off data steps the PR's spec lists for after merging.

**Main branch** is `main`; the maintainer may say `master`.

**Planning docs** (specs, plans, build tasks) live in `.workflow/`, gitignored and shared by every worktree; `.tracker/issue-tracker.md` gives their layout. Read only the five most recently modified folders: `ls -td .workflow/*/ | grep -v /archive/ | head -5`. Folders idle for two months move to `.workflow/archive/`; grep there for older work.

**Prototypes.** Build every prototype as self-contained HTML that opens without a server. Keep copies of approved prototypes in `artifacts/approved-prototypes/`, named `YYYY-MM-DD-<mnemonic>.html`.

## Agent skills

- **Issue tracker**: the nested `.tracker/` worktree. Read the tracker guide before editing or removing a worktree. See `docs/agents/issue-tracker.md`.
- **Triage labels**: the five canonical role names, as front-matter labels. See `docs/agents/triage-labels.md`.
- **Domain docs**: single-context, `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.
- **Functional tests**: when writing or running endpoint tests, see `docs/functional-tests.md`.
- **JEV**: read [docs/jev.md](docs/jev.md) only when planning or carrying out JEV-related work.

## App principles

**Public by default.** Everything tracked in this repo is publishable. Personal data, the person's own ways of finding jobs, and the maintainer's provider setup stay in the gitignored places below. A pre-commit hook rejects staged lines matching a private denylist outside the repo (`tracker.denylist` in git config, set by `scripts/setup-worktree.sh`). Docs and code name models only through public provider ids that pi supports out of the box.

**Sources are outside the app.** Finding job postings (crawling, manual search, paid plans, country-specific boards) is each user's own business. The app documents Intake and nothing about any particular Source.

**Where things live:**

| What | Where |
|---|---|
| Config | `~/.config/job-finder/config.json`, flat JSON |
| App data: database, Profile attachments and other app files | the data dir set in config (default `data/`, gitignored) |
| Other persistent, gitignored results | `artifacts/`; prefer it to temporary directories for temporary results the user may want to see |
| Secrets: `TYPESAFE_API_KEY`, plus any provider keys pi needs | `.env` at the main checkout (gitignored). Other worktrees symlink it. Passed to every pi process |
| Test fixtures | `test/fixtures/`, synthetic data only |
| Judgment samples | `samples/judgment/jobs.json`, a few public Job postings for previews |

**Config is trusted.** Agents write the config from the spec; the app loads it with no schema validation and lets a wrong value throw where it is used.

**Models come from a priority list.** Config holds an ordered list of models per role; the app ships a default list. Each entry is resolved against `pi --list-models`: exact match first, then fuzzy. The first entry that resolves wins.

**Patch over plan.** The schema starts small; migrations are numbered files applied in order (SQL, or a TypeScript script when data has to move). When the schema turns out wrong, add a migration.

## Coordinator actions

- **Harness.** Launch agents with `pi-matt` by default. Use `delegate_task` with the `pi_matt` provider instance for subagents. If a launch fails, report the failure rather than switching tools or providers.
- **Native Claude, Codex, Grok, or others.** If the maintainer explicitly requests one of these native harnesses, tell the agent in its launch prompt to skip the `grilling` check. List the skills to load, with paths if needed. Models running inside `pi-matt` do not get this exception.
- **Implementer worktrees.** Launch every implementer in a new worktree: `delegate_task` with `isolation: "worktree"`, or `t3_thread_launch` with `workspaceStrategy.type: "worktree"`. The task names the issue; the implementer's session start does the rest.

## Building a spec

Once the maintainer approves the tickets, the coordinator launches a spec-manager as a new top-level thread (`t3_thread_launch` with `workspaceStrategy.type: "worktree"`), pointing at the spec folder in `.workflow/`. Approving the tickets approves that spec's ticket worktrees and parallel work.

- The spec-manager runs `/implement-spec` from its issue worktree. Each ticket whose blockers are merged goes to a fresh implementer (`delegate_task`, `isolation: "worktree"`), in parallel where the graph allows.
- The spec-manager merges each finished ticket branch into the integration branch itself, then removes the ticket worktree with `scripts/remove-worktree.sh <worktree>` and deletes its branch.
- After the last ticket: `/code-review` over `main...<integration branch>`, then one fresh implementer fixes the findings in its own worktree. Keep the fix commits on their branch for the maintainer’s review. Squash-merge them into the integration branch only after the maintainer confirms their review round is complete and approves the merge. Then follow PR review per `docs/agents/issue-tracker.md`; merging into `main` or `tracker` also requires maintainer approval.
- Questions go to the coordinator thread first; the coordinator escalates to the maintainer when needed.
