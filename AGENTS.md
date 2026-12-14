**Environment check.** Before doing any work, verify that `grilling` is listed in your context. If it is missing and you were not told to skip the check, stop and tell the maintainer.

# Job Finder

Open-source core that triages job openings: it takes Jobs in through Intake and does everything after that (fetching Job Pages, Judgments, the Inbox). Vocabulary is in [GLOSSARY.md](GLOSSARY.md).

**Engineering standard.** Follow our skills and workflows as written, with the scope limits below.

- **Build for real use.** A prototype answers a question; this app does real work for one maintainer. Write good, direct code in short cycles. Apply production rigor where it pays off for how the app is used today. If fixing domain-model drift or other technical debt would expand the feature, agree on the deferral with the maintainer and file a follow-up.
- **Assume one operator and one app instance per SQLite database.** The maintainer stops the app before running maintenance scripts against the same database. Handle overlap that can occur within normal use; leave coordination between app instances or between the app and maintenance scripts out of scope.
- **Secure the supported deployment.** Treat fetched pages and other external inputs as untrusted, and protect secrets and private data. Use the private network for access control; revisit app-level access controls before opening the app to other users or the public.
- **Verify the change.** Keep TDD and functional-test rigor. Browser smoke tests exercise the changed feature, not a sweep for unrelated regressions. Use targeted checks for specific suspected side effects. An automated acceptance suite is planned in #30; until it lands, don't add one ad hoc.
- **Predict production.** Production runs in Docker. Anticipate how it differs from dev, such as missing dev dependencies and allowlisted files. Run Docker only when explicitly told, and never with sudo.
- **Review with proportionate scrutiny.** Follow the full review procedure and apply both Spec and Standards. Block on findings with a meaningful consequence under the supported assumptions or a violation of an explicit repo guardrail. Keep suggestions non-blocking when the extra effort buys only a marginal improvement. For example, flag obvious ways to lose data and favor simple safeguards; exhaustive recovery work is out of scope for rebuildable data.

**Session start.** Run `scripts/setup-worktree.sh` and follow what it prints. When your task names an issue or a ticket, add its branch: `scripts/setup-worktree.sh <type>-<id>/<mnemonic>`, or `scripts/setup-worktree.sh <type>-<id>.<NN>/<mnemonic>` for a ticket.

**Coordinators, spec-managers and implementers.**
- A **coordinator** plans, grills, reviews and launches agents on the `main` checkout, and commits there freely.
- A **spec-manager** builds one spec after `/to-tickets` by running `/implement-spec` (see Building a spec). It owns the issue's app worktree on `<type>-<id>/<mnemonic>`, the integration branch.
- An **implementer** writes the code for one issue in that worktree, or for a parallel ticket in a ticket worktree on `<type>-<id>.<NN>/<mnemonic>`; a second agent on the same ticket adds `-b`, then `-c`.
- The session-start script sets up every one of these worktrees. Recycle ticket worktrees for later waves or reviewers. Leave issue and ticket worktrees and branches in place after handoff or merge; the maintainer or harness manages their lifecycle. Other additional worktrees require maintainer approval.

**Development and testing.** Prefer a private copy of production data for local testing, including subagent runs; use synthetic data when a copy is unavailable or a targeted fixture is more useful. Set `JOB_FINDER_DATA_DIR` explicitly to the isolated copy or fixture directory before starting the app for testing: the worktree’s `data/` points to shared data. Keep production copies out of git; use synthetic data for committed fixtures.

**App review.** After verification, stop the test servers you started. When the maintainer asks to review the app, start it with plain `npm run dev` from your worktree using its default port, host, and configured database—override them only when explicitly instructed. Ask before starting if startup would migrate or otherwise modify live records, verify the URL in a browser and share it, and run write checks only on isolated test data.

**After a merge.** On `main`, run `npm install` and start the dev server against the live data (startup applies pending migrations). For browser-facing changes, use `playwright-cli` for a read-only smoke check of the changed feature. Run any one-off data steps the PR's spec lists for after merging.

**Main branch** is `main`; the maintainer may say `master`.

**Planning docs** (plans and autonomous build tasks) live in `.workflow/`, gitignored and shared by every worktree. Read only the five most recently modified folders: `ls -td .workflow/*/ | grep -v /archive/ | head -5`. Folders idle for two months move to `.workflow/archive/`; grep there for older work.

**Prototypes.** Build every prototype as self-contained HTML that opens without a server. Keep copies of approved prototypes in `artifacts/approved-prototypes/`, named `YYYY-MM-DD-<mnemonic>.html`.

## Agent skills

This repo requires Matt Pocock's skills (grilling, to-spec, to-tickets, implement-spec, code-review and the rest). Its tweaks to them are in `docs/agents/workflow-adjustments.md`; read it before running any of those skills. Before editing `README.md`, read `docs/agents/readme-writing.md`. Machine-specific harness setup, if any, is in the gitignored `AGENTS.local.md` at the main checkout; read it when it exists.

- **Issue tracker**: GitHub issues and PRs on `irae/job-finder`, through `gh`, for wayfinding, `/to-spec`, `/to-tickets`, and throwaway branches. `docs/agents/issue-tracker.md` still describes Forgejo and `fj` until it is rewritten; follow its workflow with `gh` instead, and don't use `scripts/fj` or `fj`.
- **Triage labels**: GitHub label mapping for `/triage` categories and states; the labels moved over unchanged. See `docs/agents/triage-labels.md`.
- **Domain docs**: single-context, `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.
- **Functional tests**: when writing or running endpoint tests, see `docs/functional-tests.md`.
- **JEV**: read [docs/jev.md](docs/jev.md) only when planning or carrying out JEV-related work.
- **Pipeline worker**: keep the worker decoupled from the queue implementation so it can move to a separate deployment. Enqueue Job IDs only; keep step state in SQLite. See [docs/pipeline.md](docs/pipeline.md).

## App principles

**Public by default.** The repository and its tracker are public on GitHub (`irae/job-finder`). Everything tracked in this repo, and everything filed on GitHub, is public. Personal data, the person's own ways of finding jobs, and the maintainer's providers, keys and proxy names stay in the gitignored places below. A private denylist outside the repo (`tracker.denylist` in git config) guards it through commit hooks; see "Commit hooks" in `docs/agents/issue-tracker.md`.

**GitHub is the source of truth.** `origin` is `git@github.com:irae/job-finder.git` and the only remote. Push branches to `origin` and open PRs with `gh`. Never push to `main` or force-push a branch someone else uses; only the maintainer merges into `main`. Forgejo is retired: never push or file anything there. ADR 0002 (Forgejo as the source of truth) is superseded; its replacement ADR is pending.

**Sources are outside the app.** Finding job postings (crawling, manual search, paid plans, country-specific boards) is each user's own business. The app documents Intake and nothing about any particular Source.

**Where things live:**

| What | Where |
|---|---|
| Config | `~/.config/job-finder/config.json`, flat JSON |
| App data: database, Profile attachments and other app files | the data dir set in config (default `data/`, gitignored) |
| Other persistent, gitignored results | `artifacts/`; prefer it to temporary directories for temporary results the user may want to see |
| Secrets: `TYPESAFE_API_KEY` | `.env` at the main checkout (gitignored). Other worktrees symlink it. The JEV client loads it when the variable is unset |
| Test fixtures | `test/fixtures/`, synthetic data only |
| Judgment samples | `samples/judgment/jobs.json`, a few public Job postings for previews |

**Config is trusted.** Agents write the config from the spec; the app loads it with no schema validation and lets a wrong value throw where it is used.

**Patch over plan.** The schema starts small; migrations are numbered files applied in order (SQL, or a TypeScript script when data has to move). When the schema turns out wrong, add a migration.

## Coordinator actions

- **Harness.** Launch agents with the default harness named in `AGENTS.local.md`. If a launch fails, report the failure rather than switching tools or providers.
- **Other harnesses.** If the maintainer explicitly requests a harness that doesn't load these skills, tell the agent in its launch prompt to skip the `grilling` check. List the skills to load, with paths if needed.
- **Implementer worktrees.** Launch every implementer as a subagent in its own new worktree. The task names the issue; the implementer's session start does the rest.

## Building a spec

**Choose the workflow by scope.** For a small, clear change, work directly from the issue in its worktree unless the maintainer asks for a spec. For a larger request, follow the usual grilling, spec, tickets, implementation, and review workflow. Follow the maintainer’s lead if they’ve already chosen a path.

Once the maintainer approves the tickets, the coordinator launches a spec-manager as a new top-level agent session in its own worktree, pointing at the spec issue and its tickets folder in `.workflow/`. Approving the tickets approves that spec's ticket worktrees and parallel work.

- The spec-manager runs `/implement-spec` from its issue worktree on `<type>-<id>/<mnemonic>`. A session on the main checkout that is asked to become the spec-manager stays the coordinator: it tells the maintainer the spec-manager needs its own top-level session and offers to launch it.
  - **Serial work** (a single unblocked ticket, serial verification, or the post-review fixer) runs as a subagent directly in the integration worktree and commits unsquashed onto `<type>-<id>/<mnemonic>`.
  - **Parallel tickets** each run in their own ticket worktree (`<type>-<id>.<NN>/<mnemonic>`); the integration worktree stays idle while parallel worktrees run so merge order never collides.
- The spec-manager merges each finished parallel ticket branch unsquashed into `<type>-<id>/<mnemonic>`. Do **not** open a draft PR during `/implement-spec`.
- After the last ticket: run `/code-review` over `main...<integration branch>`, recycling idle ticket worktrees (or using the integration worktree if none exist) so reviewers can inspect or run commands/servers in isolation without colliding.
- One fresh fixer fixes the review findings in the integration worktree, committing unsquashed onto `<type>-<id>/<mnemonic>` so the full ticket and fix history lives on one branch (and the same fixer can be resumed in place for CI or follow-up feedback).
- Push `<type>-<id>/<mnemonic>`, open a normal PR per `docs/agents/issue-tracker.md`, and verify GitHub Actions CI passes once the workflows are ported from `.forgejo/workflows`. Hand off the open PR to the maintainer, who must merge it into `main` personally. Spec-managers merge only into integration branches; they never merge a PR into `main`, even if asked.
- Questions go to the coordinator thread first; the coordinator escalates to the maintainer when needed.
