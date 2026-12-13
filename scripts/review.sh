#!/usr/bin/env bash
# Maps the action's inputs to quorum's own variables, writes where each setting came from (never its value) to
# the job summary and the log, then becomes quorum: `exec` makes quorum the step's own process, so that a cancel's
# SIGINT reaches it. A non-empty input sets its variable; an empty one sets nothing, so that it never stands in
# for a value of the config file or of quorum's defaults.
#
# The model keys arrive as QUORUM_RESEARCH_API_KEY and QUORUM_VOTER_API_KEY, in this step's environment alone;
# they go to quorum and are never printed. Writes the result and the brief line to $RUNNER_TEMP/quorum-action.
set -euo pipefail

readonly WORDS_TIMEOUT='timeout-minutes takes a whole number of minutes.'
readonly WORDS_CONFIG="config must be a path relative to the repository's root, with no .. in it."
readonly WORDS_CONFIG_CHARS='config takes letters, digits, dots, dashes, underscores and slashes only.'
readonly WORDS_COMMITS="BASE and HEAD must be the pull request's commits, each 40 to 64 hexadecimal digits."

die() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

for name in RUNNER_TEMP GITHUB_WORKSPACE GITHUB_STEP_SUMMARY BASE HEAD; do
  [ -n "${!name:-}" ] || die "$name is not set: review.sh runs in a GitHub Actions step."
done

# is_commit <value>: 40 to 64 lower-case hexadecimal digits. The sets are spelled out, since a range such as a-f
# depends on the locale.
is_commit() {
  [ "${#1}" -ge 40 ] && [ "${#1}" -le 64 ] || return 1
  case $1 in
    *[!0123456789abcdef]*) return 1 ;;
  esac
}
if ! is_commit "$BASE" || ! is_commit "$HEAD"; then
  die "$WORDS_COMMITS"
fi

# The deadline: the job's timeout less 10 minutes, 5 at least and 1440 at most, so that quorum's own deadline comes
# before the job's and its result is still written. quorum refuses a deadline over 86400000 ms, 1440 minutes, so a
# longer job gets that one, and nothing is refused here.
timeout_re='^[1-9][0-9]{0,3}$'
minutes=${INPUT_TIMEOUT_MINUTES:-}
[[ $minutes =~ $timeout_re ]] || die "$WORDS_TIMEOUT"
deadline=$((minutes - 10))
deadline_from="$deadline minutes: the job's $minutes, less 10"
if [ "$deadline" -lt 5 ]; then
  deadline=5
  deadline_from="$deadline minutes: the job's $minutes, less 10, and 5 at least"
  printf "::warning::timeout-minutes is %s: quorum's deadline is %s minutes, and the job may stop before the result is written; 15 or more leaves room for the post.\n" "$minutes" "$deadline"
elif [ "$deadline" -gt 1440 ]; then
  deadline=1440
  deadline_from="$deadline minutes: quorum's longest, under the job's $minutes"
fi

# The config file: relative, with no .. segment, so that it is one file of the base checkout.
config=${INPUT_CONFIG:-}
config_from=none
if [ -n "$config" ]; then
  case $config in
    *[!ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._/-]*) die "$WORDS_CONFIG_CHARS" ;;
  esac
  case /$config/ in
    //* | */../*) die "$WORDS_CONFIG" ;;
  esac
  config_from=$config
fi

# map_input <input> <variable>: a non-empty input sets the variable, as it came.
map_input() {
  if [ -n "${!1:-}" ]; then
    export "$2=${!1}"
  fi
}

# forget_empty <variable>: a variable that is set but empty is not passed on, whatever set it.
forget_empty() {
  if [ -z "${!1:-}" ]; then
    unset "$1"
  fi
}

map_input INPUT_PRESET QUORUM_RESEARCH_PRESET
map_input INPUT_BASE_URL QUORUM_RESEARCH_BASE_URL
map_input INPUT_MODEL QUORUM_RESEARCH_MODEL
map_input INPUT_CONTEXT_TOKENS QUORUM_RESEARCH_CONTEXT_TOKENS
map_input INPUT_VOTER_PRESET QUORUM_VOTER_PRESET
map_input INPUT_VOTER_BASE_URL QUORUM_VOTER_BASE_URL
map_input INPUT_VOTER_MODEL QUORUM_VOTER_MODEL
map_input INPUT_VOTER_CONTEXT_TOKENS QUORUM_VOTER_CONTEXT_TOKENS
map_input INPUT_PROFILES QUORUM_PROFILES
forget_empty QUORUM_RESEARCH_API_KEY
forget_empty QUORUM_VOTER_API_KEY
if [ -n "$config" ]; then
  export QUORUM_CONFIG="${GITHUB_WORKSPACE%/}/$config"
fi
export QUORUM_REVIEW_TIMEOUT_MS=$((deadline * 60000))
export QUORUM_PROGRESS=plain

# Where each setting came from. The words name a source, never a value: a public repository's summary is public.
provider_from='not set'
if [ -n "${INPUT_PRESET:-}" ]; then
  provider_from='the preset input or the QUORUM_PRESET variable'
elif [ -n "${INPUT_BASE_URL:-}" ]; then
  provider_from='the base-url input or the QUORUM_BASE_URL variable'
elif [ -n "$config" ]; then
  provider_from='the config file'
fi

model_from='not set'
if [ -n "${INPUT_MODEL:-}" ] && [ -n "${INPUT_CONTEXT_TOKENS:-}" ]; then
  model_from='set'
elif [ -n "${INPUT_MODEL:-}" ]; then
  model_from='the model alone'
elif [ -n "${INPUT_CONTEXT_TOKENS:-}" ]; then
  model_from='the context size alone'
fi

voter_from="the finder's provider"
for name in INPUT_VOTER_PRESET INPUT_VOTER_BASE_URL INPUT_VOTER_MODEL INPUT_VOTER_CONTEXT_TOKENS QUORUM_VOTER_API_KEY; do
  if [ -n "${!name:-}" ]; then
    voter_from='set'
  fi
done

profiles_from="quorum's default"
if [ -n "${INPUT_PROFILES:-}" ]; then
  profiles_from='set'
fi

# The same four presets as check-job.sh, the ones that need no key.
key_from=none
if [ -n "${QUORUM_RESEARCH_API_KEY:-}" ]; then
  key_from='set'
elif [ "${INPUT_KEYLESS:-}" = true ]; then
  key_from='none, keyless'
else
  case ${INPUT_PRESET:-} in
    ollama | lmstudio | llamacpp | vllm) key_from='none, a local preset' ;;
  esac
fi

{
  printf '\n| Setting | From |\n| --- | --- |\n'
  printf '| Provider | %s |\n' "$provider_from"
  printf '| Model, context size | %s |\n' "$model_from"
  printf '| Voter | %s |\n' "$voter_from"
  printf '| Profiles | %s |\n' "$profiles_from"
  printf '| Config file | %s |\n' "$config_from"
  printf '| Key | %s |\n' "$key_from"
  printf '| Review deadline | %s |\n\n' "$deadline_from"
} >> "$GITHUB_STEP_SUMMARY"
printf 'quorum-action: Provider: %s\n' "$provider_from"
printf 'quorum-action: Model, context size: %s\n' "$model_from"
printf 'quorum-action: Voter: %s\n' "$voter_from"
printf 'quorum-action: Profiles: %s\n' "$profiles_from"
printf 'quorum-action: Config file: %s\n' "$config_from"
printf 'quorum-action: Key: %s\n' "$key_from"
printf 'quorum-action: Review deadline: %s\n' "$deadline_from"

result_dir=$RUNNER_TEMP/quorum-action
mkdir -p "$result_dir"
rm -f "$result_dir/quorum-result.json" "$result_dir/brief.txt"
exec quorum --range "$BASE...$HEAD" --view public -f brief \
  --output json="$result_dir/quorum-result.json" --output brief="$result_dir/brief.txt"
