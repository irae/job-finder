# Job Finder

Open-source core that triages job openings: it takes Jobs in through Intake and does everything after that (fetching Job Pages, Judgments, the Inbox). Vocabulary is in [GLOSSARY.md](GLOSSARY.md).

**Low stakes.** This is a personal, low-stakes app: plan short cycles, build the simplest thing that works, and accept rough architecture early; patch it later.

**Harness.** Agents run on pi with the `pi-matt` agent dir, which injects the engineering skills (`ask-matt`, `wayfinder`, `grilling`, `to-spec`, `implement`, `tdd`, `code-review`…) into your context. You cannot detect the agent dir, only the skills: on your first request, check that `grilling` (the signature skill) is listed in your context; if it isn't, stop and tell the maintainer before any work. If it is, assume the rest are there and do not mention the check. Start subagents only through `delegate_task` on the `pi_matt` provider instance; if a launch fails, escalate rather than reach for another tool.

**Issue work.** Use two dedicated worktrees per issue: an app worktree on `<type>-<id>/<mnemonic>` from `main`, and a tracker worktree on `tracker-<id>/<mnemonic>` from and tracking `tracker`. Additional worktrees for parallel work require maintainer approval. Prepare both branches for review before merging either. A PR is not complete until both issue worktrees are cleaned up and removed. See `docs/agents/issue-tracker.md` for the review and merge workflow. Verify both worktrees and branches before editing or committing; work directly on `main` only when explicitly requested.

**Session start.** If `data` is not a symlink in the task worktree, run `scripts/setup-worktree.sh` there.

**Main branch** is `main`; the maintainer may say `master`.

**Planning docs** (specs, plans, build tasks) live in `.workflow/`, gitignored and shared by every worktree; `.tracker/issue-tracker.md` gives their layout. Read only the five most recently modified folders: `ls -td .workflow/*/ | grep -v /archive/ | head -5`. Folders idle for two months move to `.workflow/archive/`; grep there for older work.

## Agent skills

- **Issue tracker**: the local `tracker` branch, linked as `.tracker/`. See `docs/agents/issue-tracker.md`.
- **Triage labels**: the five canonical role names, as front-matter labels. See `docs/agents/triage-labels.md`.
- **Domain docs**: single-context, `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.
- **Functional tests**: when writing or running endpoint tests, see `docs/functional-tests.md`.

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

**Config is trusted.** Agents write the config from the spec; the app loads it with no schema validation and lets a wrong value throw where it is used.

**Models come from a priority list.** Config holds an ordered list of models per role; the app ships a default list. Each entry is resolved against `pi --list-models`: exact match first, then fuzzy. The first entry that resolves wins.

**Patch over plan.** The schema starts small; migrations are numbered SQL files applied in order. When the schema turns out wrong, add a migration.
