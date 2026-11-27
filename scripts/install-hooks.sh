#!/usr/bin/env bash
set -euo pipefail

scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
main=$(git worktree list --porcelain | awk '/^worktree / {print substr($0, 10); exit}')
dir=$(git rev-parse --path-format=absolute --git-path hooks)

denylist=$HOME/.config/job-finder/denylist
if [ -f "$denylist" ] && [[ $main != */private-sources/* ]]; then
  git config tracker.denylist "$denylist"
fi

for f in denylist-check pre-commit commit-msg; do
  if [ -e "$dir/$f" ] && ! grep -qE 'job-finder-hook|tracker-hook|denylist-hook|denylist-check' "$dir/$f"; then
    echo "install-hooks: $dir/$f exists and is not managed by install-hooks; leaving it alone" >&2
    exit 1
  fi
done
mkdir -p "$dir"
install -m 755 "$scripts/denylist-check.sh" "$dir/denylist-check"
cat > "$dir/pre-commit" <<'HOOK'
#!/usr/bin/env bash
# job-finder-hook
check=$(git rev-parse --show-toplevel)/scripts/check-paired-files.sh
if [ -f "$check" ]; then bash "$check" || exit 1; fi
list=$(git config --get tracker.denylist || true)
[ -n "$list" ] || exit 0
if [ ! -f "$list" ]; then
  printf 'Configured denylist file not found: %s\n' "$list" >&2
  exit 1
fi
git diff --cached --no-color --no-ext-diff -U0 --diff-filter=ACMR | awk '
  /^diff --git / {h = 1; next}
  h && /^\+\+\+ / {f = substr($0, 7); next}
  /^@@/ {h = 0; next}
  !h && /^\+/ {print f "\t" substr($0, 2)}' | "$(dirname "$0")/denylist-check" --override "$list"
HOOK
cat > "$dir/commit-msg" <<'HOOK'
#!/usr/bin/env bash
# job-finder-hook
list=$(git config --get tracker.denylist || true)
[ -n "$list" ] || exit 0
if [ ! -f "$list" ]; then
  printf 'Configured denylist file not found: %s\n' "$list" >&2
  exit 1
fi
ident() { git var "$1" | sed -E 's/ [0-9]+ [+-][0-9]{4}$//'; }
{
  sed 's/^/message\t/' "$1"
  printf 'author\t%s\n' "$(ident GIT_AUTHOR_IDENT)"
  printf 'committer\t%s\n' "$(ident GIT_COMMITTER_IDENT)"
} | "$(dirname "$0")/denylist-check" --override "$list"
HOOK
chmod +x "$dir/pre-commit" "$dir/commit-msg"
