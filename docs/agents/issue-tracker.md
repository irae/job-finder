# Issue tracker: Forgejo

Use the maintainer's Forgejo instance for issues and pull requests; everything filed there must be publishable. GitHub issues and pull requests are not monitored (see "Publishing to GitHub" below). The tools infer the repository from `git remote -v`. Use `scripts/fj` for multi-step or JSON operations (handles API auth via `fj`'s configured token) and `fj` for single-step commands.

If `scripts/fj` errors, recover with `fj` or `scripts/fj api` and report the script error to the user so they can decide whether to fix it.

## Conventions

- **Create**: `scripts/fj create "<title>" [--body "..." | --body-file <file>] [--label <label>]... [--milestone <group>] [--blocked-by <id>]...` — returns JSON with `number` and `url` in one call.
- **Read**: `scripts/fj view <n>` — returns full JSON (metadata, blockers, body, comments).
- **List / filter**: `scripts/fj list [--state open|closed|all] [--label <l>] [--milestone <m>] [--unlabeled]` — returns paginated JSON. For text search: `fj --style minimal issue search "<query>"`.
- **Group (parent/child)**: Forgejo has no native sub-issues; group related issues (a wayfinder map or backlog) under a **milestone** (`--milestone <group>` or `fj issue edit <n> milestone <group>`) and put `Part of #<parent>` at the top of a child body.
- **Block**: native Forgejo dependencies via `--blocked-by <id>` on create, or `fj issue depend add|remove <child> <blocker>`. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `scripts/fj blockers <n>` (`open_blockers: 0` means startable).
- **Claim / assign**: `scripts/fj claim <n>` assigns to the authenticated Forgejo user; unassign with `fj issue unassign <n> <user>`.
- **Comment**: `fj issue comment <n> "..."` (or `--body-file <file>`).
- **Labels**: `fj issue edit <n> labels -a <label>` / `-r <label>` (list existing labels with `fj repo labels view`).
- **Edit**: `fj issue edit <n> body "..."` / `fj issue edit <n> title "..."`.
- **Close**: `scripts/fj close <n> [--not-planned] [--comment "..."]` — posts the comment first, adds `wontfix` on `--not-planned` (Forgejo has no native `not_planned` reason), and closes.
- **Reopen**: `scripts/fj reopen <n>`.
- **Raw API**: `scripts/fj api <METHOD> <repo-relative-path> [json-body]`.
- **References**: title + ID (`Judgment design (#08)`) in prose and chat; `#NN` in commit messages.

File issues only into the user's own repo, never into the upstream skills repo. Confirm the target with `fj repo view` before the first write of a session.

## Labels

| Label | Meaning |
| --- | --- |
| `wayfinder:map` | wayfinder map issue |
| `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, `wayfinder:task` | wayfinder decision ticket type (one per ticket) |
| `findings` | historical research findings issues, closed as archived references |

Triage category and state labels live in `docs/agents/triage-labels.md`.

## Pull requests and branches

Each issue uses one dedicated app worktree on `<type>-<id>/<mnemonic>` from `main` (e.g. `feat-42/job-intake`, `doc-42/intake-guide`, `chore-42/setup`, `bug-42/dedupe`). Additional worktrees for parallel work require maintainer approval.

1. **Open PR for review**: push (`git push -u origin <branch>`) and run `fj pr create --base main --head <branch> "<title>" --body-file <file>` using the `/pr` template with `Closes #NN`. During `/implement-spec`, open a normal PR once tickets and review fixes are on `<type>-<id>/<mnemonic>`, never a draft (see `docs/agents/workflow-adjustments.md`). Draft PRs (`WIP: ` title prefix via `fj pr create`, marked ready with `fj pr edit <n> title "<title>"`) remain fine outside `/implement-spec`. Check Forgejo CI (`scripts/fj api GET /commits/<sha>/status`) before handing off for review. Review via `fj pr view <n> [diff|comments]` and `fj pr comment <n>`. Wait for maintainer approval before merging.
2. **Merge**: for work implemented through `/implement-spec`, the maintainer merges the PR personally (see [Building a spec](../../AGENTS.md#building-a-spec)). For a small bugfix or change outside that workflow, an agent may merge only if the maintainer explicitly authorized the agent to merge as part of the initial assignment. Passing CI or approval to proceed with the work is not merge authorization. Use a merge commit.
3. **Clean up after merge**: close any unclosed linked issues with `scripts/fj close <id>`, pull `main`, and remove the issue worktree and any recycled ticket worktrees from `main` with `scripts/remove-worktree.sh <worktree>`. A PR is complete only once merged, linked issues are closed, and all of its worktrees are removed.

## Commit hooks

`npm install` runs `scripts/install-hooks.sh` through the `prepare` script, which installs two repo-wide hooks shared by every worktree (it does nothing outside a git checkout, such as the Docker build). When `~/.config/job-finder/denylist` exists, it also sets `git config tracker.denylist` to it, and the hooks check against that private denylist:

- **pre-commit** rejects a commit that stages one file of a paired Detailed view / `<Outlet>` renderer without its twin (the pairs are listed in `scripts/check-paired-files.sh`), and rejects staged added lines that match the denylist.
- **commit-msg** rejects a commit whose message, author identity or committer identity matches. The only accepted identity is the maintainer's public one.

When a hook rejects a commit, fix the line, message or identity and commit again.

Forgejo's merge commit template keeps only the closing-issues line, with no `Reviewed-on:` or `Reviewed-by:` trailers.

## Publishing to GitHub

Publishing to GitHub is prohibited for agents; it is an owner-only action. Push every branch to `origin`.

Throwaway branches (`prototype/<name>`, `research/<name>`): push to `origin` without opening a PR, leave unmerged, and link the branch from the issue.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Flip to `yes` if external PRs should enter `/triage`.)_

When `yes`, triage PRs with `fj pr` and `scripts/fj api /pulls`. Forgejo PRs omit `author_association`: treat the repo owner (from `origin`) as the sole collaborator and query `scripts/fj api GET /collaborators` only for other logins.

## When a skill says "publish to the issue tracker"

- **Decisions, bugs, requests, specs (`/to-spec`)**: create a Forgejo issue (label specs `ready-for-agent`).
- **Build tickets (`/to-tickets`)**: write to gitignored `.workflow/YYYY-MM-DD-mnemonic/` (`plan.mdc`, `tasks/NN-slug.mdc` with YAML front matter `labels`, `blocked_by`, `created` using sibling task numbers) by default for autonomous sub-agent execution. Publish tickets as Forgejo issues (`scripts/fj create --label ready-for-agent --blocked-by ...`) only when the maintainer explicitly asks; never offer tickets-as-issues unprompted.

## When a skill says "fetch the relevant ticket"

- `#NN` → `scripts/fj view <NN>`.
- `.workflow/...` → read the file path.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a `wayfinder:map` issue in the effort's milestone; its **tickets** are issues in that milestone.

- **Map**: ensure the milestone exists (`fj milestone create --state open "<group>" --description "..."`), then create a `wayfinder:map` issue in `<group>` with `Destination`, `Notes`, `Decisions so far`, `Not yet specified`, and `Out of scope`.
- **Child ticket**: create a `wayfinder:<type>` (`research`, `prototype`, `grilling`, `task`) issue in `<group>` with `Part of #<map>` at the top of the body.
- **Blocking**: wire native dependencies in a second pass once IDs exist.
- **Frontier**: `scripts/fj frontier <group>` (open, unblocked, unclaimed tickets, lowest ID first).
- **Claim**: `scripts/fj claim <n>` as the session's first write (concurrency lock for parallel sessions).
- **Resolve**: `scripts/fj close <n> --comment "<answer>"`, then append `- [<title>](#<n>): <gist>` under the map's `## Decisions so far` (`fj issue edit <map> body ...`). Rule out of scope with `scripts/fj close <n> --not-planned --comment "<why>"` and add a line under `## Out of scope`.
- **Research findings**: push on a throwaway `research/<name>` branch (see Throwaway branches above).
