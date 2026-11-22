#!/usr/bin/env bash
set -euo pipefail

here=$(git rev-parse --show-toplevel)
list=$(git worktree list --porcelain)
main=$(awk '/^worktree / {print substr($0, 10); exit}' <<<"$list")
tracker=$(awk '/^worktree / {w=substr($0, 10)} $0=="branch refs/heads/tracker" {print w}' <<<"$list")

issue=${1:-}
if [ -n "$issue" ]; then
  if [ "$here" = "$main" ]; then
    echo "On main: the place to plan, grill, review, answer questions and do upkeep."
    echo "To implement $issue, move this session into a new worktree, then rerun this script there with the branch."
    exit 1
  fi
  if ! [[ $issue =~ ^[a-z]+-[0-9]+(\.[0-9]+(-[a-z])?)?/[a-z0-9-]+$ ]]; then
    echo "Expected <type>-<id>/<mnemonic> for an issue, or <type>-<id>.<NN>[-b]/<mnemonic> for a ticket, such as feat-42/job-intake or feat-42.03/intake-form; got $issue" >&2
    exit 1
  fi
  if [ "$(git branch --show-current)" != "$issue" ]; then git branch -m "$issue"; fi
fi

link() {
  if [ ! -e "$here/$1" ] && [ ! -L "$here/$1" ]; then ln -s "$2" "$here/$1"; fi
}

mkdir -p "$main/.workflow/archive" "$main/node_modules" "$main/data" "$main/artifacts"
if [ "$here" != "$main" ]; then
  link .workflow "$main/.workflow"
  link node_modules "$main/node_modules"
  link data "$main/data"
  link artifacts "$main/artifacts"
fi
if [ "$here" != "$main" ] && [ "$here" != "$tracker" ] && [ -f "$main/.env" ]; then
  link .env "$main/.env"
fi
lock_canonical_tracker() {
  local nested=$1 gitdir
  gitdir=$(git -C "$nested" rev-parse --path-format=absolute --git-dir)
  if [ ! -f "$gitdir/locked" ]; then
    git worktree lock "$nested" --reason "Canonical tracker worktree; do not remove"
  fi
}

setup_tracker() {
  local nested="$here/.tracker" branch companion= old_link= nested_branch
  git show-ref --verify --quiet refs/heads/tracker || return 0
  [ "$here" != "$tracker" ] || return 0

  branch=$(git branch --show-current)
  if [[ $branch =~ ^[[:alpha:]][[:alnum:]-]*-([0-9]+)/(.+)$ ]]; then
    companion="tracker-${BASH_REMATCH[1]}/${BASH_REMATCH[2]}"
  elif [ "$here" = "$main" ]; then
    companion=tracker
  fi

  if [ -L "$nested" ]; then
    if [ ! -e "$nested" ]; then
      old_link=$(readlink "$nested")
      unlink "$nested"
    elif [ -n "$tracker" ] && [ "$(readlink -f "$nested")" = "$tracker" ]; then
      # Leave a live legacy canonical checkout in place on main until migrated.
      [ "$here" != "$main" ] || return 0
      old_link=$(readlink "$nested")
      unlink "$nested"
    else
      echo "setup-worktree: refusing to replace unexpected symlink $nested" >&2
      return 1
    fi
  elif [ -e "$nested" ]; then
    if [ ! -f "$nested/.git" ] ||
      [ "$(git -C "$nested" rev-parse --path-format=absolute --git-common-dir)" != "$(git rev-parse --path-format=absolute --git-common-dir)" ]; then
      echo "setup-worktree: unexpected checkout at $nested; inspect it before rerunning" >&2
      return 1
    fi
    nested_branch=$(git -C "$nested" branch --show-current)
    if [ "$nested_branch" = "$companion" ]; then
      if [ "$here" = "$main" ] && [ "$companion" = tracker ]; then
        lock_canonical_tracker "$nested"
      fi
      return 0
    fi
    # Upgrade a clean detached snapshot created on worktree startup to the issue's tracker branch.
    if [ "$here" != "$main" ] && [ -z "$nested_branch" ] && [ -n "$companion" ]; then
      if [ -n "$(git -C "$nested" status --porcelain)" ]; then
        echo "setup-worktree: $nested has local changes; inspect it before switching to $companion" >&2
        return 1
      fi
      if git show-ref --verify --quiet "refs/heads/$companion"; then
        git -C "$nested" switch "$companion"
      else
        git -C "$nested" switch --track -c "$companion" tracker
      fi
      return 0
    fi
    echo "setup-worktree: unexpected checkout at $nested; inspect it before rerunning" >&2
    return 1
  fi

  if [ "$here" = "$main" ] && [ -n "$tracker" ] && [ "$tracker" != "$nested" ]; then
    echo "setup-worktree: branch 'tracker' is already checked out at $tracker; move or remove it before setting up $nested" >&2
    if [ -n "$old_link" ] && [ ! -e "$nested" ]; then ln -s "$old_link" "$nested"; fi
    return 1
  fi

  if [ -z "$companion" ]; then
    if git worktree add --detach "$nested" tracker; then return 0; fi
  elif git show-ref --verify --quiet "refs/heads/$companion"; then
    if git worktree add "$nested" "$companion"; then
      if [ "$here" = "$main" ] && [ "$companion" = tracker ]; then
        lock_canonical_tracker "$nested"
      fi
      return 0
    fi
  else
    if git worktree add --track -b "$companion" "$nested" tracker; then return 0; fi
  fi

  if [ -n "$old_link" ] && [ ! -e "$nested" ]; then ln -s "$old_link" "$nested"; fi
  return 1
}

setup_tracker
denylist=$HOME/.config/job-finder/denylist
if [ -f "$denylist" ] && [[ $main != */private-sources/* ]]; then git config tracker.denylist "$denylist"; fi
if git show-ref --verify --quiet refs/heads/tracker && [ -x "$here/.tracker/tracker" ]; then
  (cd "$here/.tracker" && ./tracker install-hook >/dev/null)
fi

for d in "$main"/.workflow/*/; do
  d=${d%/}
  [ "$(basename "$d")" = archive ] && continue
  if [ -z "$(find "$d" -newermt '2 months ago' -print -quit)" ]; then mv "$d" "$main/.workflow/archive/"; fi
done

current=$(git branch --show-current)
if [ "$here" = "$main" ]; then
  echo "On main: the place to plan, grill, review, answer questions and do upkeep."
elif [[ $issue == *.* ]]; then
  echo "Ticket worktree ready: $here on $issue. .tracker/ is a read-only snapshot; put any tracker changes in your done reply."
elif [ -n "$issue" ]; then
  echo "Issue worktrees ready: $here on $issue, with .tracker/ on $(git -C "$here/.tracker" branch --show-current). Edit and commit issue files in .tracker/."
else
  echo "In a worktree on ${current:-a detached HEAD}: any task is safe here. Move to main only for docs other agents need right away."
  echo "Working an issue? Rerun with its branch: scripts/setup-worktree.sh <type>-<id>/<mnemonic>"
fi
