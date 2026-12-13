#!/usr/bin/env bash
# Appends what the post step left in $RUNNER_TEMP/quorum-action to the job summary: quorum's lines, in a text fence,
# then the Markdown report, each when it is there. `summary.sh notice` appends the notice that a private
# repository's SARIF was not uploaded, and nothing else.
#
# quorum's lines are fixed words, numbers, commit ids and code words, with no backtick: in a fence of four backticks
# they are text and no Markdown. Should one hold a backtick all the same, the fence could be closed from inside, and
# the lines stay in the step's log.
set -euo pipefail

readonly WORDS_ARGUMENT='summary.sh takes no argument, or notice.'
readonly WORDS_BACKTICK="The post's lines held a backtick, so they are in the step's log and not in this summary."
readonly WORDS_NOTICE='The SARIF was not uploaded: code scanning on a private repository needs GitHub Code Security. Set code-scanning: true if it has it.'
readonly FENCE='````'

die() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != notice ]; }; then
  die "$WORDS_ARGUMENT"
fi

require() {
  local name
  for name in "$@"; do
    [ -n "${!name:-}" ] || die "$name is not set: summary.sh runs in a GitHub Actions step."
  done
}

if [ "${1:-}" = notice ]; then
  require GITHUB_STEP_SUMMARY
  printf '\n%s\n' "$WORDS_NOTICE" >> "$GITHUB_STEP_SUMMARY"
  printf '::notice::%s\n' "$WORDS_NOTICE"
  exit 0
fi

require RUNNER_TEMP GITHUB_STEP_SUMMARY
dir=$RUNNER_TEMP/quorum-action

# The post's lines and the report: each file's text, its trailing line feeds dropped, or nothing when it is not there.
lines=''
if [ -f "$dir/post.log" ]; then
  lines=$(< "$dir/post.log")
fi
report=''
if [ -f "$dir/quorum-summary.md" ]; then
  report=$(< "$dir/quorum-summary.md")
fi

if [ -n "$lines" ]; then
  if [[ $lines == *'`'* ]]; then
    printf '\n%s\n' "$WORDS_BACKTICK" >> "$GITHUB_STEP_SUMMARY"
  else
    printf '\n%stext\n%s\n%s\n' "$FENCE" "$lines" "$FENCE" >> "$GITHUB_STEP_SUMMARY"
  fi
fi
if [ -n "$report" ]; then
  printf '\n%s\n' "$report" >> "$GITHUB_STEP_SUMMARY"
fi
