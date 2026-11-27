#!/usr/bin/env bash
set -euo pipefail

pairs=(
  ui/YesNoResult.vue src/judgment/outlet/yes-no.ts
  ui/RatingResult.vue src/judgment/outlet/rating.ts
  ui/SingleChoiceResult.vue src/judgment/outlet/single-choice.ts
)
staged=$(git diff --cached --name-only --no-renames)
status=0
for ((i = 0; i < ${#pairs[@]}; i += 2)); do
  a=${pairs[i]} b=${pairs[i + 1]}
  has_a=$(grep -Fxc "$a" <<<"$staged" || true)
  has_b=$(grep -Fxc "$b" <<<"$staged" || true)
  if [ "$has_a" != "$has_b" ]; then
    if [ "$has_a" = 1 ]; then echo "pre-commit: $a is staged without its twin $b" >&2
    else echo "pre-commit: $b is staged without its twin $a" >&2; fi
    status=1
  fi
done
exit $status
