#!/usr/bin/env bash
set -euo pipefail

here=$(git rev-parse --show-toplevel)
list=$(git worktree list --porcelain)
main=$(awk '/^worktree / {print substr($0, 10); exit}' <<<"$list")
tracker=$(awk '/^worktree / {w=substr($0, 10)} $0=="branch refs/heads/tracker" {print w}' <<<"$list")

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
if [ -n "$tracker" ] && [ "$here" != "$tracker" ]; then link .tracker "$tracker"; fi
denylist=$HOME/.config/job-finder/denylist
if [ -f "$denylist" ] && [[ $main != */private-sources/* ]]; then git config tracker.denylist "$denylist"; fi
if [ -n "$tracker" ]; then (cd "$tracker" && ./tracker install-hook >/dev/null); fi

for d in "$main"/.workflow/*/; do
  d=${d%/}
  [ "$(basename "$d")" = archive ] && continue
  if [ -z "$(find "$d" -newermt '2 months ago' -print -quit)" ]; then mv "$d" "$main/.workflow/archive/"; fi
done
