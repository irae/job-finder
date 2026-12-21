#!/usr/bin/env bash
set -euo pipefail

here=$(git rev-parse --show-toplevel)
list=$(git worktree list --porcelain)
main=$(awk '/^worktree / {print substr($0, 10); exit}' <<<"$list")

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
  if [ -f "$main/.env" ]; then link .env "$main/.env"; fi
  if [ -d "$main/private-sources" ]; then link private-sources "$main/private-sources"; fi
  for skills in .agents/skills .claude/skills; do
    if [ -d "$main/$skills" ]; then mkdir -p "$here/$(dirname "$skills")"; link "$skills" "$main/$skills"; fi
  done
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
  echo "Ticket worktree ready: $here on $issue."
elif [ -n "$issue" ]; then
  echo "Issue worktree ready: $here on $issue."
else
  echo "In a worktree on ${current:-a detached HEAD}: any task is safe here. Move to main only for docs other agents need right away."
  echo "Working an issue? Rerun with its branch: scripts/setup-worktree.sh <type>-<id>/<mnemonic>"
fi
