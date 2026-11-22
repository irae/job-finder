#!/usr/bin/env bash
set -euo pipefail

setup=$(cd "$(dirname "$0")/../scripts" && pwd)/setup-worktree.sh
remove=$(cd "$(dirname "$0")/../scripts" && pwd)/remove-worktree.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/home" GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME"
main="$tmp/main"
git init -q -b main "$main"
git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q --allow-empty -m fixture
printf '%s\n' .tracker .workflow node_modules data artifacts > "$main/.git/info/exclude"
git -C "$main" branch tracker
git -C "$main" worktree add -q "$tmp/canonical" tracker
ln -s "$tmp/canonical" "$main/.tracker"
git -C "$main" worktree add -q -b chore-23/test "$tmp/task" main
ln -s "$tmp/canonical" "$tmp/task/.tracker"
(cd "$tmp/task" && bash "$setup")
[ ! -L "$tmp/task/.tracker" ]
[ "$(git -C "$tmp/task/.tracker" branch --show-current)" = tracker-23/test ]
[ "$(git -C "$tmp/task/.tracker" rev-parse --abbrev-ref '@{upstream}')" = tracker ]
[ -L "$main/.tracker" ]
touch "$tmp/task/.tracker/local-note"
(cd "$tmp/task" && bash "$setup")
[ -f "$tmp/task/.tracker/local-note" ]
rm "$tmp/task/.tracker/local-note"
git -C "$main" worktree remove "$tmp/task/.tracker"
(cd "$tmp/task" && bash "$setup")
[ "$(git -C "$tmp/task/.tracker" branch --show-current)" = tracker-23/test ]
git -C "$main" worktree remove "$tmp/task/.tracker"
git -C "$main" worktree remove "$tmp/task"

git -C "$main" worktree add -q -b prototype/test "$tmp/browse" main
(cd "$tmp/browse" && bash "$setup")
[ -f "$tmp/browse/.tracker/.git" ]
[ -z "$(git -C "$tmp/browse/.tracker" branch --show-current)" ]
[ "$(git -C "$tmp/browse/.tracker" rev-parse HEAD)" = "$(git -C "$main" rev-parse tracker)" ]
git -C "$main" worktree remove "$tmp/browse/.tracker"
git -C "$main" worktree remove "$tmp/browse"

git -C "$main" worktree add -q -b chore-24/test "$tmp/conflict" main
git -C "$main" worktree add -q -b tracker-24/test "$tmp/elsewhere" tracker
ln -s "$tmp/canonical" "$tmp/conflict/.tracker"
if (cd "$tmp/conflict" && bash "$setup") >"$tmp/conflict.log" 2>&1; then
  echo 'setup unexpectedly took over a checked-out companion branch' >&2
  exit 1
fi
[ "$(readlink "$tmp/conflict/.tracker")" = "$tmp/canonical" ]

source="$main/private-sources/example"
git init -q -b main "$source"
(cd "$source" && bash "$setup")
[ ! -e "$source/.tracker" ]

git -C "$main" worktree add -q -b t3/named-by-launcher "$tmp/issue" main
(cd "$tmp/issue" && bash "$setup" feat-25/issue-arg) >"$tmp/issue.log"
[ "$(git -C "$tmp/issue" branch --show-current)" = feat-25/issue-arg ]
[ "$(git -C "$tmp/issue/.tracker" branch --show-current)" = tracker-25/issue-arg ]
grep -q 'Issue worktrees ready' "$tmp/issue.log"
(cd "$tmp/issue" && bash "$setup" feat-25/issue-arg) >/dev/null
if (cd "$tmp/issue" && bash "$setup" not-an-issue) 2>/dev/null; then echo 'setup accepted a malformed branch' >&2; exit 1; fi
git -C "$main" worktree remove "$tmp/issue/.tracker"
git -C "$main" worktree remove "$tmp/issue"
git -C "$main" worktree add -q -b t3/ticket-launcher "$tmp/ticket" main
(cd "$tmp/ticket" && bash "$setup" feat-25.03-b/ticket-arg) >"$tmp/ticket.log"
[ "$(git -C "$tmp/ticket" branch --show-current)" = feat-25.03-b/ticket-arg ]
[ -z "$(git -C "$tmp/ticket/.tracker" branch --show-current)" ]
grep -q 'Ticket worktree ready' "$tmp/ticket.log"
if (cd "$tmp/ticket" && bash "$setup" feat-25.3x/bad) 2>/dev/null; then echo 'setup accepted a malformed ticket branch' >&2; exit 1; fi
git -C "$main" worktree remove "$tmp/ticket/.tracker"
git -C "$main" worktree remove "$tmp/ticket"
(cd "$main" && bash "$setup") | grep -q 'On main'
if (cd "$main" && bash "$setup" feat-26/on-main) >/dev/null; then echo 'setup set up an issue on main' >&2; exit 1; fi
[ "$(git -C "$main" branch --show-current)" = main ]

# Rehearse migrating main to a real nested .tracker worktree and verify it is locked.
unlink "$main/.tracker"
git -C "$main" worktree move "$tmp/canonical" "$main/.tracker"
(cd "$main" && bash "$setup")
[ ! -L "$main/.tracker" ]
[ "$(git -C "$main/.tracker" branch --show-current)" = tracker ]
if git -C "$main" worktree remove "$main/.tracker" 2>/dev/null; then
  echo 'canonical tracker worktree was not locked against removal' >&2
  exit 1
fi

# Two-step startup: bare setup (as on worktree create) then issue branch argument upgrades detached .tracker.
git -C "$main" worktree add -q -b t3/two-step "$tmp/two-step" main
(cd "$tmp/two-step" && bash "$setup") >/dev/null
[ -z "$(git -C "$tmp/two-step/.tracker" branch --show-current)" ]
(cd "$tmp/two-step" && bash "$setup" feat-27/two-step) >"$tmp/two-step.log"
[ "$(git -C "$tmp/two-step" branch --show-current)" = feat-27/two-step ]
[ "$(git -C "$tmp/two-step/.tracker" branch --show-current)" = tracker-27/two-step ]
[ "$(git -C "$tmp/two-step/.tracker" rev-parse --abbrev-ref '@{upstream}')" = tracker ]
grep -q 'Issue worktrees ready' "$tmp/two-step.log"

# remove-worktree.sh refuses main, canonical tracker, and symlinks; removes normal worktrees safely.
if (cd "$main" && bash "$remove" "$main") 2>/dev/null; then echo 'remove-worktree removed main' >&2; exit 1; fi
if (cd "$main" && bash "$remove" "$main/.tracker") 2>/dev/null; then echo 'remove-worktree removed canonical tracker' >&2; exit 1; fi
ln -s "$main/.tracker" "$tmp/tracker-link"
if (cd "$main" && bash "$remove" "$tmp/tracker-link") 2>/dev/null; then echo 'remove-worktree followed symlink' >&2; exit 1; fi
unlink "$tmp/tracker-link"

# Dirty nested .tracker refuses removal without forcing.
touch "$tmp/two-step/.tracker/dirty-note"
if (cd "$main" && bash "$remove" "$tmp/two-step") 2>/dev/null; then echo 'remove-worktree removed dirty nested tracker' >&2; exit 1; fi
rm "$tmp/two-step/.tracker/dirty-note"
(cd "$main" && bash "$remove" "$tmp/two-step")
[ ! -e "$tmp/two-step" ]
[ "$(git -C "$main/.tracker" branch --show-current)" = tracker ]

# remove-worktree.sh on a legacy worktree with a .tracker symlink unlinks it without touching main/.tracker.
git -C "$main" worktree add -q -b chore-28/legacy "$tmp/legacy" main
ln -s "$main/.tracker" "$tmp/legacy/.tracker"
(cd "$main" && bash "$remove" "$tmp/legacy")
[ ! -e "$tmp/legacy" ]
[ -f "$main/.tracker/.git" ]
[ "$(git -C "$main/.tracker" branch --show-current)" = tracker ]

# Broken symlink recovery on a linked worktree and on main.
git -C "$main" worktree add -q -b chore-29/dangling "$tmp/dangling" main
ln -s "$tmp/does-not-exist" "$tmp/dangling/.tracker"
(cd "$tmp/dangling" && bash "$setup") >/dev/null
[ ! -L "$tmp/dangling/.tracker" ]
[ "$(git -C "$tmp/dangling/.tracker" branch --show-current)" = tracker-29/dangling ]
(cd "$main" && bash "$remove" "$tmp/dangling")

git -C "$main" worktree unlock "$main/.tracker"
git -C "$main" worktree remove "$main/.tracker"
ln -s "$tmp/does-not-exist" "$main/.tracker"
(cd "$main" && bash "$setup") >/dev/null
[ ! -L "$main/.tracker" ]
[ "$(git -C "$main/.tracker" branch --show-current)" = tracker ]
if git -C "$main" worktree remove "$main/.tracker" 2>/dev/null; then
  echo 'recovered canonical tracker worktree was not locked' >&2
  exit 1
fi

# Unexpected live symlink on main is still refused.
git -C "$main" worktree unlock "$main/.tracker"
git -C "$main" worktree remove "$main/.tracker"
mkdir -p "$tmp/unrelated"
ln -s "$tmp/unrelated" "$main/.tracker"
if (cd "$main" && bash "$setup") 2>/dev/null; then
  echo 'setup unexpectedly replaced a live unrelated symlink' >&2
  exit 1
fi
unlink "$main/.tracker"
(cd "$main" && bash "$setup") >/dev/null

# Main refuses to create a detached .tracker when tracker is already checked out elsewhere.
git -C "$main" worktree unlock "$main/.tracker"
git -C "$main" worktree move "$main/.tracker" "$tmp/elsewhere-tracker"
if (cd "$main" && bash "$setup") 2>/dev/null; then
  echo 'setup created detached .tracker on main while tracker was checked out elsewhere' >&2
  exit 1
fi
git -C "$main" worktree move "$tmp/elsewhere-tracker" "$main/.tracker"
(cd "$main" && bash "$setup") >/dev/null

echo 'Nested tracker setup and cleanup passed'
