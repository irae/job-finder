#!/usr/bin/env bash
# denylist-check: shared denylist routine for the pre-commit and commit-msg hooks.
# Usage: denylist-check.sh [--override] <denylist> < lines
# Each stdin line is "<label><TAB><text>". !pattern lines in the denylist are stripped from the text first,
# then every other pattern is matched case-insensitively (ERE). Hits go to stderr as
# "denylist: <label>: <text>   [matches: <pattern>]". Exit 0 when clean, 1 on any hit.
# --override honors an audited DENYLIST_ALLOW (logged to <git-common-dir>/denylist-allow.log).
set -uo pipefail

override=0
if [ "${1:-}" = --override ]; then override=1; shift; fi
list=${1:?usage: denylist-check.sh [--override] <denylist>}
[ -f "$list" ] || exit 0

input=$(cat)
[ -n "$input" ] || exit 0
filtered=$input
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
[ "$bad" != 0 ] || exit 0
[ "$override" = 1 ] || exit 1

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
