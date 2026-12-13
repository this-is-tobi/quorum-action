#!/usr/bin/env bash
# Builds `quorum post` from the action's inputs, runs it, and ends with its exit code. quorum's lines go to the
# step's log and, appended, to $RUNNER_TEMP/quorum-action/post.log, which summary.sh shows in the job summary.
# `sarif` says whether quorum wrote the SARIF, for the upload step.
#
# There is no `exec`: quorum's output goes through `tee`, and this script writes `sarif` after quorum has ended. A
# cancelled post is killed, and a re-run finishes it: every step of quorum post is idempotent.
#
# GITHUB_TOKEN and QUORUM_GITHUB_API_URL arrive in this step's environment alone and go to quorum by it: the token
# is in no argument, no file and no line this script writes. Each flag is `--flag=value`, so that a value that looks
# like a flag stays the value of its own, and quorum judges it.
set -euo pipefail

# Ranges such as [1-9] and [[:space:]] depend on the locale; the checks below must not.
LC_ALL=C

readonly MAX_COMMENTS=25
readonly WORDS_MAX_COMMENTS="max-comments takes a whole number from 1 to $MAX_COMMENTS."

die() {
  printf '::error::%s\n' "$1" >&2
  exit 1
}

for name in RUNNER_TEMP GITHUB_OUTPUT; do
  [ -n "${!name:-}" ] || die "$name is not set: post.sh runs in a GitHub Actions step."
done

# The cap check 4 found: GitHub takes a review of 25 comments, and answers one of 50 only after its time limit.
max_comments=${INPUT_MAX_COMMENTS:-}
max_comments_re='^[1-9][0-9]?$'
if ! [[ $max_comments =~ $max_comments_re ]] || [ "$max_comments" -gt "$MAX_COMMENTS" ]; then
  die "$WORDS_MAX_COMMENTS"
fi

args=(post)

# add_flag <flag> <value>: a non-empty input is a flag; an empty one leaves the setting to quorum's default.
add_flag() {
  if [ -n "$2" ]; then
    args+=("$1=$2")
  fi
}

# add_list <flag> <comma-separated values>: one repeated flag for each value, the spaces around a value dropped and
# an empty value skipped.
add_list() {
  local flag=$1 rest=$2 item
  while [ -n "$rest" ]; do
    case $rest in
      *,*)
        item=${rest%%,*}
        rest=${rest#*,}
        ;;
      *)
        item=$rest
        rest=''
        ;;
    esac
    item=${item#"${item%%[![:space:]]*}"}
    item=${item%"${item##*[![:space:]]}"}
    add_flag "$flag" "$item"
  done
}

add_flag --comments "${INPUT_COMMENTS:-}"
add_list --comment-profile "${INPUT_COMMENT_PROFILES:-}"
add_list --comment-confidence "${INPUT_COMMENT_CONFIDENCE:-}"
args+=("--max-comments=$max_comments")
add_flag --author "${INPUT_AUTHOR:-}"

result_dir=$RUNNER_TEMP/quorum-action
markdown=$result_dir/quorum-summary.md
sarif=$result_dir/quorum.sarif
mkdir -p "$result_dir"
rm -f "$markdown" "$sarif"
if [ -n "${INPUT_RESULT_ID:-}" ]; then
  args+=("$result_dir/quorum-result.json" --output "markdown=$markdown" --output "sarif=$sarif")
else
  args+=(--no-result)
fi

# pipefail makes the pipeline's status quorum's, not tee's.
status=0
quorum "${args[@]}" 2>&1 | tee -a "$result_dir/post.log" || status=$?

if [ -f "$sarif" ]; then
  printf 'sarif=true\n' >> "$GITHUB_OUTPUT"
else
  printf 'sarif=false\n' >> "$GITHUB_OUTPUT"
fi
exit "$status"
