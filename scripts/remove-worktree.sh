#!/usr/bin/env bash
set -euo pipefail

if [ $# -ne 1 ] || [ -z "$1" ]; then
  echo "usage: scripts/remove-worktree.sh <worktree-path>" >&2
  exit 2
fi

list=$(git worktree list --porcelain)
main=$(awk '/^worktree / {print substr($0, 10); exit}' <<<"$list")
tracker=$(awk '/^worktree / {w=substr($0, 10)} $0=="branch refs/heads/tracker" {print w}' <<<"$list")

if [ ! -e "$1" ] && [ ! -L "$1" ]; then
  echo "remove-worktree: path does not exist: $1" >&2
  exit 1
fi
if [ -L "$1" ]; then
  echo "remove-worktree: refusing to remove symlink target: $1" >&2
  exit 1
fi

target=$(cd -P "$1" && pwd)

if [ "$target" = "$main" ]; then
  echo "remove-worktree: refusing to remove main checkout $main" >&2
  exit 1
fi
if [ "$target" = "$main/.tracker" ] || { [ -n "$tracker" ] && [ "$target" = "$tracker" ]; }; then
  echo "remove-worktree: refusing to remove canonical tracker worktree $target" >&2
  exit 1
fi

registered=$(awk -v t="$target" '
  /^worktree / {if (found) {print "yes " b; exit}; w=substr($0, 10); found=(w==t); b=""}
  found && /^branch / {b=substr($0, 8)}
  END {if (found) print "yes " b}
' <<<"$list")

if [ -z "$registered" ]; then
  echo "remove-worktree: not a registered git worktree: $target" >&2
  exit 1
fi

target_branch=${registered#yes }
if [ "$target_branch" = refs/heads/main ] || [ "$target_branch" = refs/heads/tracker ]; then
  echo "remove-worktree: refusing to remove worktree on protected branch ${target_branch#refs/heads/}: $target" >&2
  exit 1
fi

nested="$target/.tracker"
if [ -L "$nested" ]; then
  unlink "$nested"
elif [ -e "$nested" ]; then
  nested_real=$(cd -P "$nested" && pwd)
  if [ "$nested_real" = "$main/.tracker" ] || { [ -n "$tracker" ] && [ "$nested_real" = "$tracker" ]; }; then
    echo "remove-worktree: refusing to remove canonical tracker worktree $nested_real" >&2
    exit 1
  fi
  nested_branch=$(git -C "$nested" branch --show-current 2>/dev/null || true)
  if [ "$nested_branch" = tracker ] || [ "$nested_branch" = main ]; then
    echo "remove-worktree: refusing to remove nested worktree on protected branch $nested_branch: $nested" >&2
    exit 1
  fi
  git -C "$main" worktree remove "$nested"
fi

git -C "$main" worktree remove "$target"
