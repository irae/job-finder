# Workflow adjustments to Matt Pocock's skills

This repo follows Matt Pocock's skills as written, with the tweaks below. Each tweak names the skill it changes and points to where the detail lives. The issue tracker throughout is GitHub (`docs/agents/issue-tracker.md`).

## All skills

- The environment check, worktrees and roles, "Public by default" and the engineering standard's scope limits are in `AGENTS.md`.

## grilling, grill-with-docs and domain-modeling

- One context: `GLOSSARY.md` and `docs/adr/` at the root (`docs/agents/domain.md`).
- `README.md` is exempt from `GLOSSARY.md` and uses product vocabulary instead (`docs/agents/readme-writing.md`).

## to-spec

- A spec is a GitHub issue labelled `ready-for-agent` (`docs/agents/issue-tracker.md`).

## to-tickets

- Tickets go to the gitignored `.workflow/YYYY-MM-DD-mnemonic/` folder as `plan.mdc` plus `tasks/NN-slug.mdc`, not to tracker issues. Publish them as issues only when the maintainer asks.
- Which `.workflow/` folders to read: "Planning docs" in `AGENTS.md`.

## implement-spec

- The run follows "Building a spec" in `AGENTS.md`.
- **Handoff.** When the maintainer asks for the spec-manager as a new thread, launching it hands the spec off, and the coordinator's part ends once that thread starts. From then on the spec-manager owns the run. It asks the maintainer its questions and reports completion in its own thread; for this case, that replaces "Questions go to the coordinator thread first" in `AGENTS.md`. Write the launch prompt to match. The coordinator monitors the thread or asks it for replies only when the maintainer explicitly asks for that.

## code-review

- Scrutiny and reviewer worktrees follow "Review with proportionate scrutiny" and "Building a spec" in `AGENTS.md`.

## triage

- Category and state roles map to this tracker's labels in `docs/agents/triage-labels.md`.
- External PRs are not a triage surface (`docs/agents/issue-tracker.md`).

## wayfinder

- Maps and tickets share a milestone, and GitHub issue search lists startable tickets (`docs/agents/issue-tracker.md`).

## tdd

- Test rigor follows "Verify the change" in `AGENTS.md`; endpoint tests follow `docs/functional-tests.md`.

## prototype

- Prototype format and approved copies: "Prototypes" in `AGENTS.md`.

## research

- Research findings land on a throwaway `research/<name>` branch linked from the issue, or under `research/` when kept.

## pr

- PR bodies use the `/pr` template with `Closes #NN` (`Refs #NN` when the issue has work left). Commit messages are plain English.
