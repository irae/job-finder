# Workflow adjustments to Matt Pocock's skills

This repo follows Matt Pocock's skills as written, with the tweaks below. Each tweak names the skill it changes and points to where the detail lives. The issue tracker throughout is a private Forgejo, not GitHub; treat it as public.

## All skills

- **Environment check.** `AGENTS.md` asks every agent to confirm the `grilling` skill is loaded before doing any work, so a session missing the skills stops early.
- **Worktrees.** Every session starts with `scripts/setup-worktree.sh`, and each issue or ticket gets its own branch and worktree. The naming and roles (coordinator, spec-manager, implementer) are in `AGENTS.md`.
- **Public by default.** Everything the skills write to the tracker or the repo must be publishable. A private denylist, checked by local hooks, enforces it (`docs/agents/issue-tracker.md`).
- **Scope limits.** The engineering standard in `AGENTS.md` sets how much rigor to apply: one operator, one app instance per database, the private network as access control.

## grilling, grill-with-docs and domain-modeling

- One context: `GLOSSARY.md` and `docs/adr/` at the root (`docs/agents/domain.md`).
- `README.md` is exempt from `GLOSSARY.md` and uses product vocabulary instead (`docs/agents/readme-writing.md`).

## to-spec

- A spec is a Forgejo issue labelled `ready-for-agent` (`docs/agents/issue-tracker.md`).

## to-tickets

- Tickets go to the gitignored `.workflow/YYYY-MM-DD-mnemonic/` folder as `plan.mdc` plus `tasks/NN-slug.mdc`, not to tracker issues. Publish them as issues only when the maintainer asks.
- Agents read only the five most recently modified `.workflow/` folders; idle folders move to `.workflow/archive/`.

## implement-spec

- A spec-manager runs it from the issue worktree on `<type>-<id>/<mnemonic>`, the integration branch.
- Parallel tickets run in ticket worktrees on `<type>-<id>.<NN>/<mnemonic>` and merge unsquashed into the integration branch. Serial tickets and the review fixer commit directly onto it.
- Ticket worktrees are recycled for later waves and reviewers, then removed at the end.
- No draft PR during the run. After review fixes, open one normal PR, check Forgejo CI, and merge with a merge commit after the maintainer approves.

The full sequence is under "Building a spec" in `AGENTS.md`.

## code-review

- Apply both Spec and Standards with proportionate scrutiny: block only on findings with a meaningful consequence under the supported assumptions, or on a broken repo guardrail (`AGENTS.md`).
- Reviewers recycle idle ticket worktrees so they can run commands and servers in isolation.

## triage

- Category and state roles map to this tracker's labels in `docs/agents/triage-labels.md`.
- External PRs are not a triage surface (`docs/agents/issue-tracker.md`).

## wayfinder

- Forgejo has no sub-issues, so a map and its tickets share a milestone, and `scripts/fj frontier` lists startable tickets (`docs/agents/issue-tracker.md`).

## tdd

- Keep TDD and functional-test rigor; endpoint tests follow `docs/functional-tests.md`.
- Browser smoke tests cover the changed feature only. An automated acceptance suite is out of scope.

## prototype

- Every prototype is self-contained HTML that opens without a server. Approved copies go to `artifacts/approved-prototypes/`.

## research

- Research findings land on a throwaway `research/<name>` branch linked from the issue, or under `research/` when kept.

## pr

- PR bodies use the `/pr` template with `Closes #NN`. Commit messages are plain English.
