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

# Installs the shared denylist routine plus the pre-commit and commit-msg hooks that call it.
# Refuses to overwrite a file it doesn't manage; rewriting its own files is idempotent.
install_denylist_hooks() {
  local dir f
  dir=$(git rev-parse --path-format=absolute --git-path hooks)
  for f in denylist-check pre-commit commit-msg; do
    if [ -e "$dir/$f" ] && ! grep -qE 'tracker-hook|denylist-hook|denylist-check:' "$dir/$f"; then
      echo "setup-worktree: $dir/$f exists and is not managed by setup-worktree; leaving it alone" >&2
      return 1
    fi
  done
  mkdir -p "$dir"
  install -m 755 "$(dirname "${BASH_SOURCE[0]}")/denylist-check.sh" "$dir/denylist-check"
  cat > "$dir/pre-commit" <<'EOF'
#!/usr/bin/env bash
# denylist-hook: rejects staged added lines matching the denylist named by git config tracker.denylist (!pattern lines allowlist)
list=$(git config --get tracker.denylist || true)
[ -n "$list" ] && [ -f "$list" ] || exit 0
git diff --cached --no-color --no-ext-diff -U0 --diff-filter=ACMR | awk '
  /^\+\+\+ / {f = substr($0, 7); next}
  /^\+/ {print f "\t" substr($0, 2)}' | "$(dirname "$0")/denylist-check" --override "$list"
EOF
  cat > "$dir/commit-msg" <<'EOF'
#!/usr/bin/env bash
# denylist-hook: rejects a commit whose message, author or committer identity matches the denylist named by git config tracker.denylist
list=$(git config --get tracker.denylist || true)
[ -n "$list" ] && [ -f "$list" ] || exit 0
ident() { git var "$1" | sed -E 's/ [0-9]+ [+-][0-9]{4}$//'; }
{
  sed -e '/^# -\{24\} >8 -\{24\}$/,$d' -e '/^#/d' "$1" | sed 's/^/message\t/'
  printf 'author\t%s\n' "$(ident GIT_AUTHOR_IDENT)"
  printf 'committer\t%s\n' "$(ident GIT_COMMITTER_IDENT)"
} | "$(dirname "$0")/denylist-check" --override "$list"
EOF
  chmod +x "$dir/pre-commit" "$dir/commit-msg"
}

denylist=$HOME/.config/job-finder/denylist
if [ -f "$denylist" ] && [[ $main != */private-sources/* ]]; then
  git config tracker.denylist "$denylist"
  install_denylist_hooks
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
