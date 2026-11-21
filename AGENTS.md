**Environment check.** Before doing any work, verify that `grilling` is listed in your context. If it is missing and you were not told to skip the check, stop and tell the maintainer.

# Job Finder

Open-source core that triages job openings: it takes Jobs in through Intake and does everything after that (fetching Job Pages, Judgments, the Inbox). Vocabulary is in [GLOSSARY.md](GLOSSARY.md).

**Low stakes.** This is a personal, low-stakes app: plan short cycles, build the simplest thing that works, and accept rough architecture early; patch it later.

**Issue work.** Use two dedicated worktrees per issue: an app worktree on `<type>-<id>/<mnemonic>` from `main`, and its nested `.tracker/` worktree on `tracker-<id>/<mnemonic>` from and tracking `tracker`. Additional worktrees for parallel work require maintainer approval. Prepare both branches for review before merging either. A PR is not complete until both issue worktrees are cleaned up and removed. See `docs/agents/issue-tracker.md` for the review and merge workflow. Verify both worktrees and branches before editing or committing; work directly on `main` only when explicitly requested.

**Session start.** In an app task worktree, run `scripts/setup-worktree.sh` if `data` is not a symlink or `.tracker/` is missing or still a symlink.

**Development and testing.** Prefer a private copy of production data for local testing, including subagent runs; use synthetic data when a copy is unavailable or a targeted fixture is more useful. Set `JOB_FINDER_DATA_DIR` explicitly to the isolated copy or fixture directory before starting the app for testing: the worktree’s `data/` points to shared data. Keep production copies out of git; use synthetic data for committed fixtures.

**App review.** After verification, stop the test servers you started. Leave one localhost app instance running on an available custom port (`JOB_FINDER_PORT`), reading the configured real database rather than test data or a snapshot. Verify the review URL in a browser and share it with the maintainer. Ask before connecting if startup would migrate or otherwise modify live records; run write checks only on isolated test data.

**Main branch** is `main`; the maintainer may say `master`.

**Planning docs** (specs, plans, build tasks) live in `.workflow/`, gitignored and shared by every worktree; `.tracker/issue-tracker.md` gives their layout. Read only the five most recently modified folders: `ls -td .workflow/*/ | grep -v /archive/ | head -5`. Folders idle for two months move to `.workflow/archive/`; grep there for older work.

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
- **Thread worktrees.** When launching a thread in a new worktree, set `workspaceStrategy.type` to `worktree`. The launcher creates the worktree and checks out the branch before the thread starts. Don't pre-create the worktree or put checkout instructions in the prompt.
