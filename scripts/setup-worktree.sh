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
fi

install_denylist_hook() {
  local h
  h=$(git rev-parse --path-format=absolute --git-path hooks)/pre-commit
  if [ -e "$h" ] && ! grep -qE 'tracker-hook|denylist-hook' "$h"; then
    echo "setup-worktree: $h exists and is not managed by setup-worktree; leaving it alone" >&2
    return 1
  fi
  mkdir -p "$(dirname "$h")"
  cat > "$h" <<'EOF'
#!/usr/bin/env bash
# denylist-hook: rejects staged added lines matching the denylist named by git config tracker.denylist (!pattern lines allowlist)
list=$(git config --get tracker.denylist || true)
[ -n "$list" ] && [ -f "$list" ] || exit 0
added=$(git diff --cached --no-color --no-ext-diff -U0 --diff-filter=ACMR | awk '
  /^\+\+\+ / {f = substr($0, 7); next}
  /^\+/ {print f "\t" substr($0, 2)}')
[ -n "$added" ] || exit 0
filtered=$added
while IFS= read -r p || [ -n "$p" ]; do
  case $p in "!"*) filtered=$(sed -E "s|${p#!}||Ig" <<<"$filtered") ;; esac
done < "$list"
bad=0
while IFS= read -r p || [ -n "$p" ]; do
  case $p in ""|"#"*|"!"*) continue ;; esac
  hits=$(grep -iE -e "$p" <<<"$filtered" || true)
  [ -n "$hits" ] || continue
  while IFS=$'\t' read -r f l; do
    echo "denylist: $f: $l   [matches: $p]" >&2
  done <<<"$hits"
  bad=1
done < "$list"
if [ "$bad" != 0 ]; then
  allow=${DENYLIST_ALLOW:-}
  re_outer='^Approved by [A-Za-z][A-Za-z0-9._ -]* in \[(.+)\]$'
  re_harness='(^|,[[:space:]]*)harness=[^][:space:],]'
  re_host='(^|,[[:space:]]*)hostname=[^][:space:],]'
  re_session='(^|,[[:space:]]*)session(Id)?=[^][:space:],]'
  re_ts='(^|,[[:space:]]*)timestamp=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}'
  if [[ "$allow" =~ $re_outer ]]; then
    details=${BASH_REMATCH[1]}
    if [[ "$details" =~ $re_harness ]] && [[ "$details" =~ $re_host ]] && [[ "$details" =~ $re_session ]] && [[ "$details" =~ $re_ts ]]; then
      log=$(git rev-parse --path-format=absolute --git-common-dir)/denylist-allow.log
      printf '%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$allow" >> "$log"
      echo "denylist: force-allowed ($allow)" >&2
      exit 0
    fi
  fi
  echo 'denylist: commit rejected (with explicit maintainer permission, set DENYLIST_ALLOW="Approved by <Name> in [harness=<chain>, hostname=<host>, session=<id>, timestamp=<ISO-8601>]")' >&2
  exit 1
fi
EOF
  chmod +x "$h"
}

denylist=$HOME/.config/job-finder/denylist
if [ -f "$denylist" ] && [[ $main != */private-sources/* ]]; then
  git config tracker.denylist "$denylist"
  install_denylist_hook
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
