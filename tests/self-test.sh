#!/usr/bin/env bash
# The self-test's checks, run by tests.yml's `self-test` job on the Action's own pull request, after the post action
# has run on it: `self-test.sh first` after the first post, `self-test.sh again` after the second, on the same result
# and the same head. The pull request must hold one summary comment of github-actions[bot], edited in place, and no
# review of github-actions[bot], since a review that finds nothing has no line comment to post.
#
# `first` writes the id of the summary comment to $RUNNER_TEMP/self-test.id, and `again` compares it. Every list is
# read with `gh api --paginate`, the job's token and 1 s between calls, and counted with one line for each item: under
# --paginate, --jq runs on each page, so `--jq length` would print one count for each page.
#
# Exits 0, or 1 with a line that starts `self-test:` on stderr.
set -euo pipefail

readonly AUTHOR='github-actions[bot]'
readonly MARKER='<!-- quorum:summary:v1 -->'

fail() {
  printf 'self-test: %s\n' "$1" >&2
  exit 1
}

mode=${1:-}
if [ "$#" -ne 1 ] || { [ "$mode" != first ] && [ "$mode" != again ]; }; then
  fail 'usage: self-test.sh first|again'
fi
for name in GH_TOKEN REPOSITORY PULL HEAD RUNNER_TEMP; do
  [ -n "${!name:-}" ] || fail "$name is not set: self-test.sh runs in a GitHub Actions step."
done

short=${HEAD:0:7}
# quorum's words: the status block under the summary, and the last `posted on` line of the post's log. The four counts
# keep the one order of quorum's words: in a review, already posted, on its file, in the summary alone.
readonly STATUS="Posted for \`$short\`: 0 line comments in a review, 0 already posted on this pull request, 0 on its file, 0 in this summary alone."
readonly UPDATED="posted on $short: the summary updated, 0 line comments in a review, 0 already posted, 0 on its file, 0 in the summary alone"
readonly IS_SUMMARY=".user.login == \"$AUTHOR\" and (.body | split(\"\\n\") | .[0]) == \"$MARKER\""

# Below, a call of the API or a read of a file is the whole of an assignment, never nested in an argument or a test: `set -e`
# ends the script on a failure only there, and a failed call that was counted as an empty list would pass.

# api <path> [flags]: one call of the API with the job's token, after 1 s.
api() {
  sleep 1
  gh api "$@"
}

# ids <path> <test>: the id of each item of a list, in every page, that the jq test selects, one on each line.
ids() {
  api "$1" --paginate --jq ".[] | select($2) | .id"
}

# count_lines <lines>: how many lines, none for an empty text.
count_lines() {
  if [ -z "$1" ]; then
    printf '0\n'
  else
    printf '%s\n' "$1" | wc -l | tr -d ' '
  fi
}

# A run that a newer push overtook posted nothing, since quorum post posts on the head of the pull request alone: the
# newer push's run does the checking.
pull_head=$(api "repos/$REPOSITORY/pulls/$PULL" --jq .head.sha)
if [ "$pull_head" != "$HEAD" ]; then
  printf 'self-test: the pull request has moved past %s, so this run checks nothing\n' "$short"
  exit 0
fi

summaries=$(ids "repos/$REPOSITORY/issues/$PULL/comments" "$IS_SUMMARY")
count=$(count_lines "$summaries")
[ "$count" = 1 ] || fail "$count summary comments of $AUTHOR on this pull request, where 1 is expected"
id=$summaries

if [ "$mode" = first ]; then
  body=$(api "repos/$REPOSITORY/issues/comments/$id" --jq .body)
  [[ $body == *"$STATUS"* ]] || fail "the summary comment does not name $short"
  review_ids=$(ids "repos/$REPOSITORY/pulls/$PULL/reviews" ".user.login == \"$AUTHOR\"")
  reviews=$(count_lines "$review_ids")
  [ "$reviews" = 0 ] || fail "$AUTHOR posted a review on a pull request with no finding"
  printf '%s\n' "$id" > "$RUNNER_TEMP/self-test.id"
else
  recorded=$(< "$RUNNER_TEMP/self-test.id")
  [ "$id" = "$recorded" ] || fail 'the second post replaced the summary comment instead of editing it'
  log=$RUNNER_TEMP/quorum-action/post.log
  last=''
  if [ -f "$log" ]; then
    last=$(grep '^posted on ' "$log" | tail -n 1 || true)
  fi
  [ "$last" = "$UPDATED" ] || fail 'the second post did not say the summary updated'
fi
