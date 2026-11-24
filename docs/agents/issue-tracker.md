# Issue tracker: Forgejo

Issues and pull requests live on Forgejo, inferred automatically from `git remote -v`. Use `scripts/fj` for multi-step or JSON operations (handles API auth via `fj`'s configured token) and `fj` for single-step commands. Keep all issues, comments, and PRs publishable (public by default).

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

File issues only into the user's own repo — never into `mattpocock/skills` unless the user owns it. Confirm the target with `fj repo view` before the first write of a session.

## Labels

| Label | Meaning |
| --- | --- |
| `wayfinder:map` | wayfinder map issue |
| `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, `wayfinder:task` | wayfinder decision ticket type (one per ticket) |
| `findings` | historical research findings issues, closed as archived references |

Triage category and state labels live in `docs/agents/triage-labels.md`.

## Pull requests and branches

Each issue uses one dedicated app worktree on `<type>-<id>/<mnemonic>` from `main` (e.g. `feat-42/job-intake`, `doc-42/intake-guide`, `chore-42/setup`, `bug-42/dedupe`). Additional worktrees for parallel work require maintainer approval.

1. **Open PR for review**: push (`git push -u origin <branch>`) and run `fj pr create --base main --head <branch> "<title>" --body-file <file>` using the `/pr` template with `Closes #NN`. For `/implement-spec`, open a draft PR (`WIP: ` title prefix) after the first ticket merges into the integration branch and mark it ready at the end with `fj pr edit <n> title "<title>"`. Single-issue branches open a normal PR when ready. Review via `fj pr view <n> [diff|comments]` and `fj pr comment <n>`. Wait for maintainer approval before merging.
   **Review for production.** Consider how the change behaves in the deployed Docker image, not just in the dev server. For changes that depend on new files at runtime, check `.dockerignore`, the `Dockerfile` build and runtime stages, and the production entry point. If packaging or serving could differ from dev, verify the affected behavior in the built image using isolated test data. A green dev smoke test or build alone does not prove the deployed image contains and serves the files.
2. **Merge and clean up**: merge (`fj pr merge <n>` or in Forgejo; close any unclosed issue with `scripts/fj close <id>`), pull `main`, and remove the worktree from `main` with `scripts/remove-worktree.sh <worktree>`. A PR is complete only once merged, linked issues are closed, and its worktree is removed.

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
