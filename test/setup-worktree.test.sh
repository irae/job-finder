#!/usr/bin/env bash
set -euo pipefail

setup=$(cd "$(dirname "$0")/../scripts" && pwd)/setup-worktree.sh
remove=$(cd "$(dirname "$0")/../scripts" && pwd)/remove-worktree.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/home" GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME/.config/job-finder"
printf '!https?://github\\.com/example-user\\b\n!Ada Example-User\n!ada@example-user\\.invalid\n\\bexample-user\\b\nsecret-token\n' > "$HOME/.config/job-finder/denylist"

main="$tmp/main"
git init -q -b main "$main"
git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q --allow-empty -m fixture
printf '%s\n' .tracker .workflow node_modules data artifacts .env > "$main/.git/info/exclude"
touch "$main/.env"
# Even if a legacy local tracker branch exists, setup-worktree must not create .tracker/ or tracker-* branches.
git -C "$main" branch tracker

# Main checkout setup
(cd "$main" && bash "$setup") | grep -q 'On main'
[ ! -e "$main/.tracker" ]
[ "$(git -C "$main" config --get tracker.denylist)" = "$HOME/.config/job-finder/denylist" ]
[ -x "$main/.git/hooks/pre-commit" ]
if (cd "$main" && bash "$setup" feat-26/on-main) >/dev/null; then
  echo 'setup set up an issue on main' >&2
  exit 1
fi
[ "$(git -C "$main" branch --show-current)" = main ]

# Denylist hook: rejects denied lines, allows !pattern allowlist, still rejects mixed lines.
printf 'ok line with https://github.com/example-user/repo\n' > "$main/allowed.txt"
git -C "$main" add allowed.txt
git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'allowlisted url'

printf 'https://github.com/example-user/repo and example-user\n' > "$main/mixed.txt"
git -C "$main" add mixed.txt
if git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'mixed' 2>/dev/null; then
  echo 'denylist hook allowed mixed allowlist + denied token' >&2
  exit 1
fi
git -C "$main" reset -q HEAD mixed.txt && rm "$main/mixed.txt"

printf 'contains secret-token\n' > "$main/bad.txt"
git -C "$main" add bad.txt
if git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'bad' 2>/dev/null; then
  echo 'denylist hook allowed denied token' >&2
  exit 1
fi
git -C "$main" reset -q HEAD bad.txt
printf '++ contains secret-token\n' > "$main/bad.txt"
git -C "$main" add bad.txt
if git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'bad' 2>/dev/null; then
  echo 'denylist hook took an added ++ line for a header' >&2
  exit 1
fi
if DENYLIST_ALLOW='Approved by Maintainer in [harness=CLI]' git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'bad-partial-allow' 2>/dev/null; then
  echo 'denylist hook accepted incomplete DENYLIST_ALLOW' >&2
  exit 1
fi
DENYLIST_ALLOW='Approved by Maintainer in [harness=CLI/Agent, hostname=devbox, session=sess-1, timestamp=2026-11-26T21:00:00Z]' \
  git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'force-allowed' 2>/dev/null
grep -q 'Approved by Maintainer in \[harness=CLI/Agent, hostname=devbox, session=sess-1, timestamp=2026-11-26T21:00:00Z\]' "$main/.git/denylist-allow.log"
git -C "$main" reset -q --hard HEAD~1

# commit-msg hook: checks the message and the author and committer identities, same allowlist and override.
[ -x "$main/.git/hooks/commit-msg" ]
commit() { git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q --allow-empty "$@"; }
if commit -m 'leaks secret-token in the message' 2>"$tmp/msg.err"; then
  echo 'commit-msg hook allowed a denylisted message' >&2
  exit 1
fi
grep -q 'secret-token' "$tmp/msg.err"
commit -m 'see https://github.com/example-user/repo'
commit -m 'clean message'
if git -C "$main" -c user.name=Test -c user.email=test@example-user.lan commit -q --allow-empty -m 'bad author' 2>"$tmp/author.err"; then
  echo 'commit-msg hook allowed a denylisted author email' >&2
  exit 1
fi
grep -q 'example-user.lan' "$tmp/author.err"
if GIT_COMMITTER_EMAIL=ci@example-user.lan commit -m 'bad committer' 2>/dev/null; then
  echo 'commit-msg hook allowed a denylisted committer email' >&2
  exit 1
fi
git -C "$main" -c 'user.name=Ada Example-User' -c user.email=ada@example-user.invalid commit -q --allow-empty -m 'allowlisted identity'
if DENYLIST_ALLOW='Approved by Maintainer in [harness=CLI]' commit -m 'secret-token partial allow' 2>/dev/null; then
  echo 'commit-msg hook accepted incomplete DENYLIST_ALLOW' >&2
  exit 1
fi
DENYLIST_ALLOW='Approved by Maintainer in [harness=CLI/Agent, hostname=devbox, session=sess-2, timestamp=2026-11-27T10:00:00Z]' \
  commit -m 'force-allowed secret-token' 2>/dev/null
grep -q 'session=sess-2' "$main/.git/denylist-allow.log"
[ "$(git -C "$main" log -1 --format=%s)" = 'force-allowed secret-token' ]
mv "$main/.git/denylist-allow.log" "$tmp/allow.log"; mkdir "$main/.git/denylist-allow.log"
if DENYLIST_ALLOW='Approved by Maintainer in [harness=CLI/Agent, hostname=devbox, session=sess-3, timestamp=2026-11-27T10:00:00Z]' \
  commit -m 'unaudited secret-token' 2>/dev/null; then
  echo 'override passed without writing the audit log' >&2
  exit 1
fi
rmdir "$main/.git/denylist-allow.log"; mv "$tmp/allow.log" "$main/.git/denylist-allow.log"
if commit -m $'clean subject\n# kept by git: secret-token' 2>/dev/null; then
  echo 'commit-msg hook skipped a # line that git keeps' >&2
  exit 1
fi
git -C "$main" reset -q --hard HEAD~4

# Hook installer is idempotent and leaves foreign hooks alone.
before=$(cat "$main/.git/hooks/commit-msg")
(cd "$main" && bash "$setup") >/dev/null
[ "$(cat "$main/.git/hooks/commit-msg")" = "$before" ]
foreign="$tmp/foreign"
git init -q -b main "$foreign"
printf '#!/bin/sh\nexit 0\n' > "$foreign/.git/hooks/commit-msg"
if (cd "$foreign" && bash "$setup") >/dev/null 2>&1; then
  echo 'setup overwrote or ignored a foreign commit-msg hook' >&2
  exit 1
fi
[ "$(cat "$foreign/.git/hooks/commit-msg")" = "$(printf '#!/bin/sh\nexit 0')" ]

# Linked issue worktree: renames branch, symlinks shared dirs + .env, creates NO .tracker or tracker-* branch.
git -C "$main" worktree add -q -b t3/named-by-launcher "$tmp/issue" main
(cd "$tmp/issue" && bash "$setup") >/dev/null
[ ! -e "$tmp/issue/.tracker" ]
(cd "$tmp/issue" && bash "$setup" feat-25/issue-arg) >"$tmp/issue.log"
[ "$(git -C "$tmp/issue" branch --show-current)" = feat-25/issue-arg ]
[ ! -e "$tmp/issue/.tracker" ]
[ -L "$tmp/issue/.workflow" ] && [ -L "$tmp/issue/node_modules" ] && [ -L "$tmp/issue/data" ] && [ -L "$tmp/issue/artifacts" ] && [ -L "$tmp/issue/.env" ]
if git -C "$main" show-ref --verify --quiet refs/heads/tracker-25/issue-arg; then
  echo 'setup unexpectedly created a tracker-* branch' >&2
  exit 1
fi
grep -q 'Issue worktree ready' "$tmp/issue.log"
(cd "$tmp/issue" && bash "$setup" feat-25/issue-arg) >/dev/null
if (cd "$tmp/issue" && bash "$setup" not-an-issue) 2>/dev/null; then
  echo 'setup accepted a malformed branch' >&2
  exit 1
fi
(cd "$main" && bash "$remove" "$tmp/issue")
[ ! -e "$tmp/issue" ]

# Ticket worktree
git -C "$main" worktree add -q -b t3/ticket-launcher "$tmp/ticket" main
(cd "$tmp/ticket" && bash "$setup" feat-25.03-b/ticket-arg) >"$tmp/ticket.log"
[ "$(git -C "$tmp/ticket" branch --show-current)" = feat-25.03-b/ticket-arg ]
[ ! -e "$tmp/ticket/.tracker" ]
grep -q 'Ticket worktree ready' "$tmp/ticket.log"
if (cd "$tmp/ticket" && bash "$setup" feat-25.3x/bad) 2>/dev/null; then
  echo 'setup accepted a malformed ticket branch' >&2
  exit 1
fi
(cd "$main" && bash "$remove" "$tmp/ticket")
[ ! -e "$tmp/ticket" ]

# Private source repo skips tracker.denylist config
source="$main/private-sources/example"
git init -q -b main "$source"
(cd "$source" && bash "$setup") >/dev/null
[ ! -e "$source/.tracker" ]
if git -C "$source" config --get tracker.denylist >/dev/null 2>&1; then
  echo 'setup configured tracker.denylist inside private-sources' >&2
  exit 1
fi

# remove-worktree.sh refuses main and symlinks, and still safely cleans up any legacy nested .tracker worktree.
if (cd "$main" && bash "$remove" "$main") 2>/dev/null; then echo 'remove-worktree removed main' >&2; exit 1; fi
ln -s "$main" "$tmp/main-link"
if (cd "$main" && bash "$remove" "$tmp/main-link") 2>/dev/null; then echo 'remove-worktree followed symlink' >&2; exit 1; fi
unlink "$tmp/main-link"

git -C "$main" worktree add -q -b chore-28/legacy "$tmp/legacy" main
git -C "$main" worktree add -q --detach "$tmp/legacy/.tracker" tracker
(cd "$main" && bash "$remove" "$tmp/legacy")
[ ! -e "$tmp/legacy" ]

echo 'Worktree setup, denylist hook, and cleanup passed'
