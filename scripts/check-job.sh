#!/usr/bin/env bash
# The job's checks, made before quorum is installed or run. `check-job.sh review` judges the event, the pull
# request's repository, the commit that is checked out and the model key; `check-job.sh post` judges the event, the
# repository and code-scanning. A skip and a failure each end the checks, with fixed words only: the one value they
# print, an event's name, is checked first. The key is never given to this script, only whether it is set.
#
# Writes `skip` to GITHUB_OUTPUT, and `outcome=skipped` too for a review that skips.
set -euo pipefail

# Ranges such as [a-z] depend on the locale; the checks below must not.
LC_ALL=C

readonly WORDS_TARGET="quorum-action does not run on pull_request_target, which gives a fork's code this repository's secrets."
readonly WORDS_FORK="quorum-action does not review a fork's pull request."
readonly WORDS_HEAD="The review job must check out the base commit, github.event.pull_request.base.sha, and never the pull request's head."
readonly WORDS_NO_KEY='No model key is set, so quorum did not review this pull request. Set the QUORUM_API_KEY secret, or keyless: true for a provider that needs none.'
readonly WORDS_ON_NO_KEY='on-no-key takes skip or fail.'
readonly WORDS_CODE_SCANNING='code-scanning takes auto, true or false.'

die() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

mode=${1:-}
if [ "$#" -ne 1 ] || { [ "$mode" != review ] && [ "$mode" != post ]; }; then
  die 'check-job.sh takes review or post.'
fi

require() {
  local name
  for name in "$@"; do
    [ -n "${!name:-}" ] || die "$name is not set: check-job.sh runs in a GitHub Actions step."
  done
}

require GITHUB_OUTPUT GITHUB_STEP_SUMMARY
printf '### quorum-action: %s\n\n' "$mode" >> "$GITHUB_STEP_SUMMARY"
require GITHUB_EVENT_NAME GITHUB_REPOSITORY

# fail <words>: the job fails, and the summary says why.
fail() {
  printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  die "$1"
}

# skip <words>: nothing is reviewed or posted, and the steps after this one install and run nothing.
skip() {
  printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  printf '::notice::%s\n' "$1"
  printf 'skip=true\n' >> "$GITHUB_OUTPUT"
  if [ "$mode" = review ]; then
    printf 'outcome=skipped\n' >> "$GITHUB_OUTPUT"
  fi
  exit 0
}

if [ "$GITHUB_EVENT_NAME" = pull_request_target ]; then
  fail "$WORDS_TARGET"
fi
if [ "$GITHUB_EVENT_NAME" != pull_request ]; then
  done_word=reviewed
  if [ "$mode" = post ]; then
    done_word=posted
  fi
  event_name='not one GitHub names'
  if [[ $GITHUB_EVENT_NAME =~ ^[a-z_]+$ ]]; then
    event_name=$GITHUB_EVENT_NAME
  fi
  skip "quorum-action reviews pull requests; this run's event is $event_name, so nothing was $done_word."
fi

if [ "${HEAD_REPOSITORY:-}" != "$GITHUB_REPOSITORY" ]; then
  skip "$WORDS_FORK"
fi

if [ "$mode" = post ]; then
  case ${INPUT_CODE_SCANNING:-} in
    auto | true | false) ;;
    *) fail "$WORDS_CODE_SCANNING" ;;
  esac
  printf 'skip=false\n' >> "$GITHUB_OUTPUT"
  exit 0
fi

require GITHUB_WORKSPACE BASE_SHA
head_commit=$(git -C "$GITHUB_WORKSPACE" rev-parse HEAD 2> /dev/null) || head_commit=''
if [ "$head_commit" != "$BASE_SHA" ]; then
  fail "$WORDS_HEAD"
fi

case ${INPUT_ON_NO_KEY:-} in
  skip | fail) ;;
  *) fail "$WORDS_ON_NO_KEY" ;;
esac

# A key is set only when the flag says true exactly; a preset is local only when it is one of the four.
local_preset=false
case ${INPUT_PRESET:-} in
  ollama | lmstudio | llamacpp | vllm) local_preset=true ;;
esac
if [ "${INPUT_API_KEY_SET:-}" != true ] && [ "$local_preset" = false ] && [ "${INPUT_KEYLESS:-}" != true ]; then
  if [ "$INPUT_ON_NO_KEY" = fail ]; then
    fail "$WORDS_NO_KEY"
  fi
  skip "$WORDS_NO_KEY"
fi

printf 'skip=false\n' >> "$GITHUB_OUTPUT"
