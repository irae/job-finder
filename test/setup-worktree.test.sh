#!/usr/bin/env bash
set -euo pipefail

setup=$(cd "$(dirname "$0")/../scripts" && pwd)/setup-worktree.sh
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
mkdir -p "$main/private-sources/example" "$main/.agents/skills/grilling" "$main/.claude/skills"
touch "$main/.agents/skills/grilling/SKILL.md"
ln -s ../../.agents/skills/grilling "$main/.claude/skills/grilling"
# Even if a legacy local tracker branch exists, setup-worktree must not create .tracker/ or tracker-* branches.
git -C "$main" branch tracker

# Main checkout setup
(cd "$main" && bash "$setup") | grep -q 'On main'
[ ! -e "$main/.tracker" ]
if git -C "$main" config --get tracker.denylist >/dev/null || [ -e "$main/.git/hooks/pre-commit" ] || [ -e "$main/.git/hooks/commit-msg" ]; then
  echo 'setup-worktree installed repo-wide hooks or config' >&2
  exit 1
fi
if (cd "$main" && bash "$setup" feat-26/on-main) >/dev/null; then
  echo 'setup set up an issue on main' >&2
  exit 1
fi
[ "$(git -C "$main" branch --show-current)" = main ]

# Linked issue worktree: renames branch, symlinks shared dirs + .env, creates NO .tracker or tracker-* branch.
git -C "$main" worktree add -q -b t3/named-by-launcher "$tmp/issue" main
(cd "$tmp/issue" && bash "$setup") >/dev/null
[ ! -e "$tmp/issue/.tracker" ]
(cd "$tmp/issue" && bash "$setup" feat-25/issue-arg) >"$tmp/issue.log"
[ "$(git -C "$tmp/issue" branch --show-current)" = feat-25/issue-arg ]
[ ! -e "$tmp/issue/.tracker" ]
[ -L "$tmp/issue/.workflow" ] && [ -L "$tmp/issue/node_modules" ] && [ -L "$tmp/issue/data" ] && [ -L "$tmp/issue/artifacts" ] && [ -L "$tmp/issue/.env" ]
[ -L "$tmp/issue/private-sources" ] && [ -d "$tmp/issue/private-sources/example" ]
[ -L "$tmp/issue/.agents/skills" ] && [ -L "$tmp/issue/.claude/skills" ] && [ -f "$tmp/issue/.claude/skills/grilling/SKILL.md" ]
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

echo 'Worktree setup passed'
