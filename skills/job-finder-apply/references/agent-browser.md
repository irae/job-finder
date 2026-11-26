# Using `agent-browser` for Job Applications

Load this reference only when neither a built-in browser tool nor `playwright-cli` is used and you are using `vercel-labs/agent-browser`.

## Open a Visible Browser or Attach via CDP

Always pass `--session <name>` so your tabs stay isolated from other agents, and pass `--profile "<browserProfileDir>"` (from `cli.ts start` / `cli.ts status`, `<stateDir>/browser-profile`) so logins and cookies are shared across agents:

```bash
# Launch a visible Chrome window with the shared persistent profile
agent-browser --session job-apply --profile "<browserProfileDir>" --headed open "https://example.com/jobs/123"

# Or connect to a running Chrome over CDP and open a dedicated tab
agent-browser --session job-apply --cdp 9222 tab new "https://example.com/jobs/123"
```

## Inspect and Fill Forms

Use interactive snapshots (`-i`) to get compact `@eN` element refs:

```bash
agent-browser --session job-apply snapshot -i
agent-browser --session job-apply fill @e3 "Jane Doe"
agent-browser --session job-apply fill @e4 "jane@example.com"
agent-browser --session job-apply select @e7 "Remote"
agent-browser --session job-apply check @e9
```

Re-run `snapshot -i` after page navigation or multi-step transitions. If an input ignores `fill`, focus it and insert text:

```bash
agent-browser --session job-apply focus @e3
agent-browser --session job-apply keyboard inserttext "Jane Doe"
```

## Attach a Synced Resume PDF

Pass the file-input ref and the local PDF path from `<stateDir>/candidate/` (never read the PDF):

```bash
agent-browser --session job-apply upload @e11 "/path/to/stateDir/candidate/resume.pdf"
```

## Stop Before Submit & Advanced Help

- Leave the visible tab open for the user to review and click Submit. Never click the final Submit button.
- For version-matched flags, iframes, or dialogs, run `agent-browser skills get core`.
- When the session is finished, run `agent-browser --session job-apply close` (if launched by `agent-browser`).
