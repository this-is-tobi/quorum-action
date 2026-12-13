#!/usr/bin/env bash
# Reads what quorum left in $RUNNER_TEMP/quorum-action: the brief line, one line of quorum's fixed words, becomes
# `outcome` and `exit-code`, and goes to the job summary; `result` says whether the result file is there. Without
# a line that matches the anchored pattern, quorum ended before a result (2 or 3) or wrote something else, and
# `outcome` is error: nothing is read loosely and nothing is passed on but one of four words and a number.
set -euo pipefail

# [[:print:]] and the pattern's classes must not depend on the locale.
LC_ALL=C

for name in RUNNER_TEMP GITHUB_OUTPUT GITHUB_STEP_SUMMARY; do
  [ -n "${!name:-}" ] || {
    printf '::error::%s is not set: outcome.sh runs in a GitHub Actions step.\n' "$name" >&2
    exit 1
  }
done

dir=$RUNNER_TEMP/quorum-action
line=''
if [ -f "$dir/brief.txt" ]; then
  {
    IFS= read -r line || true
    if IFS= read -r _; then
      line=''
    fi
  } < "$dir/brief.txt"
fi

outcome=error
exit_code=''
pattern='^quorum: (pass|findings|incomplete|interrupted): .*; exit ([0-9]+)$'
if [ -n "$line" ] && [[ $line != *[![:print:]]* ]] && [[ $line =~ $pattern ]]; then
  outcome=${BASH_REMATCH[1]}
  exit_code=${BASH_REMATCH[2]}
  printf '%s\n' "$line" >> "$GITHUB_STEP_SUMMARY"
fi

result=false
if [ -f "$dir/quorum-result.json" ]; then
  result=true
fi

printf 'outcome=%s\nexit-code=%s\nresult=%s\n' "$outcome" "$exit_code" "$result" >> "$GITHUB_OUTPUT"
