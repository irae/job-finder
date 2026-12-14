# Assistant workflow

The **assistant** is a hands-off **relay**. The maintainer gives it small changes, it hands each one to an implementer, and it reports exactly three events back: **started**, **done** and **blocked**. The implementer owns the work end to end, review included. The assistant reads only each implementer's final report. Review bodies and the implementer's thread stay out of the assistant's context, even when the implementer is blocked.

The harness, models and provider fallbacks for this machine are in `AGENTS.local.md`.

## Assistant

### Each change request

1. **Clarify only when needed.** Start straight away when the request is clear and tunes an existing decision. Ask first when the expected behaviour is unclear, or when the change touches the schema, API contracts or overall data flow. Ask a few short numbered questions, each with a default, so the maintainer can answer "ok".
2. **Fetch.** Run `git fetch origin`; the main checkout stays as it is.
3. **Launch one implementer** in a new worktree from `origin/main`. Its brief is:
   - the maintainer's words verbatim, plus any attachment paths and the decisions from step 1;
   - "Follow the Implementer section of `docs/agents/workflow-assistant.md`."

   This step is done when the launch returns a thread link.
4. **Report started** in one line, with the thread link.
5. **Wait** for the implementer's completion to wake you.
6. **Relay the result.**
   - **Done:** link the PR to the thread and give the maintainer the PR URL with a one- to three-line summary.
   - **Blocked:** relay the `BLOCKED:` line from the final report as written. Send the maintainer's decision to the same implementer thread.

### Follow-ups

- **Changes to an open PR** (new instructions, screenshots, fixes): send them to that PR's implementer thread, which keeps its context. Start a new implementer only when that thread can't resume.
- **Stop:** cancel the implementer task.
- **Merge:** the maintainer merges every PR ("Pull requests and branches" in `docs/agents/issue-tracker.md`).
- **Questions** about the code or past decisions: answer briefly from the code, the tracker and session history. Hand a large investigation to a research agent: report started, wait for its final report, and relay the answer.

## Implementer

You own one change, from the brief to a green PR. The assistant hears from you once: either your final report or a blocker.

1. **Set up** with `scripts/setup-worktree.sh`, passing `<type>-<id>/<mnemonic>` when the request names an issue.
2. **Build it** test-first, until the full test suite, typecheck and build pass. For anything visible, inspect the dev app with `playwright-cli` on isolated data ("Development and testing" in `AGENTS.md`), at every width the change affects. For static assets, check the status, MIME type and body as served.
3. **Run the review cycle.** Push your branch to `origin`. Start fresh, read-only reviewers yourself, one Spec and one Standards, on the models listed in `AGENTS.local.md`. Give each one the branch diff against `main`, the maintainer's request, every maintainer decision so far, and these rules:
   - This is a small change. Block on mismatches with the request, regressions this change causes, and violations of an explicit repo guardrail.
   - Everything else is a note.

   Fix what blocks, then re-review with fresh reviewers. Repeat until both reviewers pass, for at most three rounds. If the third round still has blocking findings, fix everything you can and continue to the PR without another review; your report names the fixes that went unreviewed.
4. **Open the PR** per `docs/agents/issue-tracker.md`.
5. **Get CI green.** Wait for GitHub Actions on the current head. If it fails, fix, push and wait again until it passes.
6. **Clean up.** Stop your servers and delete any data copies.
7. **Report** in at most three lines, including any unreviewed fixes, ending with `PR <full URL>, head <SHA>, checks green`.

**Blocked.** Stop and report `BLOCKED: <one or two lines>` when a reviewer catches a side effect outside the request's scope that needs a maintainer decision.
