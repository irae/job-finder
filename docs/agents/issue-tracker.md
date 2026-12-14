# Issue tracker: GitHub

Use GitHub issues and pull requests in `irae/job-finder`, through `gh`. Everything filed or pushed is public. Check the target with `gh repo view` before the first write of a session.

## Issues

- **Create**: `gh issue create --title "…" --body-file <file> --label <label> --milestone <group>`.
- **Read**: `gh issue view <n>`; **list/filter**: `gh issue list` with `--state`, `--label`, `--milestone`, `--assignee`, or `--search`.
- **Frontier** (open, unblocked, unclaimed tickets): `gh issue list --search "milestone:<group> no:assignee -is:blocked -label:wayfinder:map -label:findings"`.
- **Blockers**: `gh api repos/irae/job-finder/issues/<n>/dependencies/blocked_by`.
- **Group**: This workflow does not use GitHub sub-issues; group related issues under a milestone and put `Part of #<parent>` at the top of a child body.
- **Claim**: `gh issue edit <n> --add-assignee @me`.
- **Edit**: `gh issue edit <n> --body-file <file>` (or `--title`, `--add-label`, `--remove-label`, `--milestone`).
- **Comment**: `gh issue comment <n> --body-file <file>`.
- **Close**: `gh issue close <n>`; for an unplanned issue use `gh issue close <n> --reason "not planned"`. **Reopen**: `gh issue reopen <n>`.
- **References**: use title + ID (`Judgment design (#8)`) in prose and chat; `#NN` in commit messages.

Before any `gh` command that posts an issue or PR body or comment, write the text to a file and run this one-liner, replacing `body.md` with that file: `denylist=$(git config --get tracker.denylist) && test -f "$denylist" && test -r "$denylist" && printf 'body\t%s\n' "$(<body.md)" | "$(git rev-parse --path-format=absolute --git-path hooks)/denylist-check" "$denylist"`. Post only if the check succeeds, then pass the same file with `--body-file`.

Outside issues are welcome and get `needs-triage`. Outside PRs are not a triage surface.

## Labels

Category and state labels are listed in [triage-labels.md](triage-labels.md).

## Pull requests and branches

Each issue uses one dedicated app worktree on `<type>-<id>/<mnemonic>` from `main` (e.g. `feat-42/job-intake`, `doc-42/intake-guide`, `chore-42/setup`, `bug-42/dedupe`). Additional worktrees for parallel work require maintainer approval.

Push only issue, ticket and throwaway (`prototype/`, `research/`) branches to `origin`. Never push agent checkpoints or other refs: everything pushed is public. Throwaway branches stay unmerged and are linked from the issue.

1. **Open PR for review**: push with `git push -u origin <branch>` and run `gh pr create --base main --head <branch> --title "…" --body-file <file>` using the `/pr` template with `Closes #NN`; use `Refs #NN` instead when the issue has work left after the PR. During `/implement-spec`, open a normal PR once tickets and review fixes are on `<type>-<id>/<mnemonic>`, never a draft (see `docs/agents/workflow-adjustments.md`). Check GitHub Actions on the current head before handoff. Review with `gh pr view <n>` and `gh pr diff <n>`; comment with `gh pr comment <n> --body-file <file>`. The maintainer merges every PR with a merge commit, the only enabled method.
2. **After merge**: pull `main`. GitHub closes the `Closes` issues; issues referenced with `Refs` stay open until their remaining work is complete.

## Commit hooks

`npm install` runs `scripts/install-hooks.sh` through the `prepare` script, which installs repo-wide hooks shared by every worktree. When `~/.config/job-finder/denylist` exists, it configures `git config tracker.denylist` to it; the hooks reject staged added lines and commit metadata that match the private denylist. The pre-commit hook also checks paired Detailed view / `<Outlet>` renderer files. Fix any rejected line or identity before committing.

## When a skill says “publish to the issue tracker”

- **Decisions, bugs, requests, specs (`/to-spec`)**: create a GitHub issue (label specs `ready-for-agent`).
- **Build tickets (`/to-tickets`)**: write to gitignored `.workflow/YYYY-MM-DD-mnemonic/` (`plan.mdc`, `tasks/NN-slug.mdc` with YAML front matter `labels`, `blocked_by`, `created` using sibling task numbers) by default for autonomous sub-agent execution. Publish tickets as GitHub issues only when the maintainer explicitly asks; never offer tickets-as-issues unprompted.

## When a skill says “fetch the relevant ticket”

- `#NN` → `gh issue view <NN>`.
- `.workflow/...` → read the file path.

## Wayfinding operations

Used by `/wayfinder`. A **map** is an issue in the effort's milestone; its **tickets** share the milestone and start with `Part of #<map>`.

- **Map**: create a `wayfinder:map` issue with `Destination`, `Notes`, `Decisions so far`, `Not yet specified`, and `Out of scope`.
- **Child ticket**: create a `wayfinder:<type>` (`research`, `prototype`, `grilling`, `task`) issue in that milestone.
- **Blocking**: use the GitHub issue dependencies API once IDs exist.
- **Frontier** and **Claim**: as under Issues; claim as the session's first write.
- **Resolve**: close the ticket with a comment, then append `- [<title>](#<n>): <gist>` under the map's `## Decisions so far`. Close out-of-scope tickets with `--reason "not planned"` and add a line under `## Out of scope`.
