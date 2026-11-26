# Using `playwright-cli` for Job Applications

Load this reference only when your harness has no built-in browser tool and you are using `playwright-cli`.

## Open a Visible Browser or Attach via CDP

Use a dedicated named session (`-s=job-apply`) with a visible window and the shared persistent profile directory (`<browserProfileDir>`, returned by `cli.ts start` / `cli.ts status` at `<stateDir>/browser-profile`), or attach to an already-open Chrome/Edge over CDP:

```bash
# Launch a visible browser with the shared persistent profile
playwright-cli -s=job-apply open --browser=chrome --persistent --profile="<browserProfileDir>" --headed "https://example.com/jobs/123"

# Open additional jobs in new tabs in the same session
playwright-cli -s=job-apply tab-new "https://example.com/jobs/456"

# Or attach to an existing Chrome launched with --remote-debugging-port=9222
playwright-cli -s=job-apply attach --cdp=http://127.0.0.1:9222
playwright-cli -s=job-apply tab-new "https://example.com/jobs/123"
```

If global `playwright-cli` is missing, substitute `npx playwright cli`.

## Inspect and Fill Forms

Take a snapshot to obtain element refs (`e1`, `e2`, ...), then fill fields using those refs:

```bash
playwright-cli -s=job-apply snapshot
playwright-cli -s=job-apply fill e5 "Jane Doe"
playwright-cli -s=job-apply fill e6 "jane@example.com"
playwright-cli -s=job-apply select e9 "Remote"
playwright-cli -s=job-apply check e12
```

Re-run `playwright-cli -s=job-apply snapshot` after navigating or opening multi-step form sections.

## Attach a Synced Resume PDF

Click the file input or upload button, then supply the local path from `<stateDir>/candidate/` (never read the PDF):

```bash
playwright-cli -s=job-apply click e14
playwright-cli -s=job-apply upload "/path/to/stateDir/candidate/resume.pdf"
```

For dropzone-only upload areas:

```bash
playwright-cli -s=job-apply drop e14 --path="/path/to/stateDir/candidate/resume.pdf"
```

## Stop Before Submit & Cleanup

- Leave the visible tab open on the completed form so the user can review and click Submit.
- Never pass `--submit` to `fill` and never click the final Submit button.
- After the user finishes, detach (`playwright-cli -s=job-apply detach`) when using CDP, or close (`playwright-cli -s=job-apply close`) when using a launched browser.
