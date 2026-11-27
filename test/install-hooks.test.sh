#!/usr/bin/env bash
set -euo pipefail

repo=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/home" GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME/.config/job-finder"
printf '!https?://github\\.com/example-user\\b\n!Ada Example-User\n!ada@example-user\\.invalid\n\\bexample-user\\b\nsecret-token\n' > "$HOME/.config/job-finder/denylist"
prepare=$(node -p "require('$repo/package.json').scripts.prepare")

# prepare is a no-op without .git or the installer, as in the Docker build stage.
mkdir "$tmp/docker"
cp "$repo/package.json" "$tmp/docker/"
(cd "$tmp/docker" && sh -c "$prepare")
mkdir -p "$tmp/docker/scripts" && cp "$repo/scripts/install-hooks.sh" "$tmp/docker/scripts/"
(cd "$tmp/docker" && sh -c "$prepare")
git init -q -b main "$tmp/no-installer"
(cd "$tmp/no-installer" && sh -c "$prepare")
[ ! -e "$tmp/no-installer/.git/hooks/pre-commit" ]

main="$tmp/main"
git init -q -b main "$main"
mkdir "$main/scripts"
cp "$repo"/scripts/{install-hooks.sh,check-paired-files.sh,denylist-check.sh} "$main/scripts/"
git -C "$main" add scripts
git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q -m fixture
(cd "$main" && sh -c "$prepare")
[ "$(git -C "$main" config --get tracker.denylist)" = "$HOME/.config/job-finder/denylist" ]
[ -x "$main/.git/hooks/pre-commit" ] && [ -x "$main/.git/hooks/commit-msg" ]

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

# Paired-file parity: one side of a Vue/Markdown pair without its twin is rejected.
commit() { git -C "$main" -c user.name=Test -c user.email=test@example.invalid commit -q "$@"; }
pairs=(ui/YesNoResult.vue src/judgment/outlet/yes-no.ts ui/RatingResult.vue src/judgment/outlet/rating.ts ui/SingleChoiceResult.vue src/judgment/outlet/single-choice.ts)
mkdir -p "$main/ui" "$main/src/judgment/outlet"
for f in "${pairs[@]}"; do echo v1 > "$main/$f"; done
git -C "$main" add -A && commit -m 'add pairs'
for f in "${pairs[@]}"; do
  echo v2 >> "$main/$f"
  git -C "$main" add "$f"
  if commit -m "half pair $f" 2>"$tmp/pair.err"; then
    echo "pre-commit allowed $f without its twin" >&2
    exit 1
  fi
  grep -q 'without its twin' "$tmp/pair.err"
  git -C "$main" reset -q --hard HEAD
done
for ((i = 0; i < ${#pairs[@]}; i += 2)); do
  echo v3 >> "$main/${pairs[i]}"; echo v3 >> "$main/${pairs[i + 1]}"
  git -C "$main" add "${pairs[i]}" "${pairs[i + 1]}" && commit -m "both sides $i"
done
echo unrelated > "$main/unrelated.txt"
git -C "$main" add unrelated.txt && commit -m 'unrelated'
git -C "$main" rm -q "${pairs[0]}"
if commit -m 'delete one side' 2>/dev/null; then echo 'pre-commit allowed deleting one side of a pair' >&2; exit 1; fi
git -C "$main" reset -q --hard HEAD

# Without a denylist, pre-commit still checks pairs and commit-msg passes.
git -C "$main" config --unset tracker.denylist
commit --allow-empty -m 'secret-token without denylist'
echo v4 >> "$main/${pairs[0]}" && git -C "$main" add "${pairs[0]}"
if commit -m 'half pair without denylist' 2>/dev/null; then echo 'pre-commit skipped pairs without a denylist' >&2; exit 1; fi
git -C "$main" reset -q --hard HEAD

git -C "$main" config tracker.denylist ''
commit --allow-empty -m 'secret-token with empty denylist setting'
git -C "$main" config tracker.denylist "$tmp/missing-denylist"
if commit --allow-empty -m 'clean but denylist is missing' 2>"$tmp/missing.err"; then
  echo 'pre-commit allowed a commit with a missing configured denylist' >&2
  exit 1
fi
grep -q 'Configured denylist file not found' "$tmp/missing.err"
printf 'clean message\n' > "$tmp/message"
if (cd "$main" && .git/hooks/commit-msg "$tmp/message") 2>"$tmp/missing.err"; then
  echo 'commit-msg passed with a missing configured denylist' >&2
  exit 1
fi
grep -q 'Configured denylist file not found' "$tmp/missing.err"
git -C "$main" config --unset tracker.denylist

# Installer is idempotent, upgrades legacy denylist hooks and leaves foreign hooks alone.
before=$(cat "$main/.git/hooks/pre-commit")
(cd "$main" && bash scripts/install-hooks.sh)
[ "$(cat "$main/.git/hooks/pre-commit")" = "$before" ]
printf '#!/usr/bin/env bash\n# denylist-hook\n' > "$main/.git/hooks/pre-commit"
(cd "$main" && bash scripts/install-hooks.sh)
[ "$(cat "$main/.git/hooks/pre-commit")" = "$before" ]
foreign="$tmp/foreign"
git init -q -b main "$foreign"
printf '#!/bin/sh\nexit 0\n' > "$foreign/.git/hooks/commit-msg"
if (cd "$foreign" && bash "$main/scripts/install-hooks.sh") >/dev/null 2>&1; then
  echo 'install-hooks overwrote or ignored a foreign commit-msg hook' >&2
  exit 1
fi
[ "$(cat "$foreign/.git/hooks/commit-msg")" = "$(printf '#!/bin/sh\nexit 0')" ]

# Hooks are repo-wide: a linked worktree uses them without running setup.
git -C "$main" worktree add -q -b feat-1/linked "$tmp/linked" main
echo v5 >> "$tmp/linked/${pairs[2]}" && git -C "$tmp/linked" add "${pairs[2]}"
if git -C "$tmp/linked" -c user.name=Test -c user.email=test@example.invalid commit -q -m 'half pair in worktree' 2>/dev/null; then
  echo 'linked worktree skipped the paired-file hook' >&2
  exit 1
fi

# Private source repos skip tracker.denylist config.
source="$main/private-sources/example"
git init -q -b main "$source"
(cd "$source" && bash "$main/scripts/install-hooks.sh")
if git -C "$source" config --get tracker.denylist >/dev/null 2>&1; then
  echo 'install-hooks configured tracker.denylist inside private-sources' >&2
  exit 1
fi

echo 'Hook installer, paired-file and denylist hooks passed'
