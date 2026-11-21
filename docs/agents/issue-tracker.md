# Issue tracker

Issues live on the local `tracker` branch. Each app worktree has a real, gitignored `.tracker/` checkout so issue file links stay inside the workspace. Read `.tracker/issue-tracker.md` before tracker operations or removing an issue worktree.

- Setup creates or reattaches `tracker-<id>/<mnemonic>` for issue branches; `scripts/setup-worktree.sh <type>-<id>/<mnemonic>` first renames a launcher-named branch to the issue branch. Other app worktrees get a detached snapshot for browsing, not editing. To refresh a clean snapshot, run `git -C .tracker switch --detach tracker`. Setup never resets existing checkouts.
- Setup replaces a legacy task-worktree symlink only if it points to the canonical tracker. It leaves the main checkout's symlink alone. If the companion branch is already checked out elsewhere, setup stops; finish that worktree or explicitly move it before retrying. Repos without a local `tracker` branch get no tracker checkout.
- Keep recursive tooling out of `.tracker/` and `private-sources/`. Configure any private Source watcher to exclude nested `.tracker/` directories too; the app dev server and Vitest already do.
- Open new issues on the canonical `tracker` branch. After review and merge, remove the nested tracker worktree with `git worktree remove <app-worktree>/.tracker` **before** removing the app worktree. If Git refuses because of local changes, inspect them; do not force removal.
- **Main migration (maintainer approval only):** From the main checkout, verify that `.tracker` is a symlink to the clean worktree on branch `tracker`. Record its target (`realpath .tracker`), `unlink .tracker`, then run `git worktree move <recorded-target> .tracker`. If the move fails and `.tracker` does not exist, restore the symlink to the recorded target. Verify `git -C .tracker branch --show-current` prints `tracker`.

The `tracker` script creates and closes issues and serializes commits; it does not edit issue bodies. The tracker instructions call for editing bodies and then running `tracker commit`.
