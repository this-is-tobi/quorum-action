#!/usr/bin/env bash
# Installs the quorum release this commit of quorum-action pins, or the one quorum-version names, into
# $RUNNER_TEMP/quorum-action/bin and puts that directory on the PATH. The binary is checked before it is
# installed: by the SHA-256 quorum.pin holds, or, for a version the pin does not hold, by its attestation.
set -euo pipefail

here=${BASH_SOURCE[0]}
case $here in
  */*) here=${here%/*} ;;
  *) here=. ;;
esac
root=$(cd "$here/.." && pwd)
# shellcheck source=scripts/pin-lib.sh
. "$here/pin-lib.sh"

die() {
  pin_fail "$1"
  exit 1
}

for name in RUNNER_TEMP GITHUB_PATH GITHUB_OUTPUT GITHUB_STEP_SUMMARY; do
  [ -n "${!name:-}" ] || die "$name is not set: install.sh runs in a GitHub Actions step."
done

runner_words='quorum-action runs on Linux and macOS runners, x64 or arm64.'
case ${RUNNER_OS:-} in
  Linux) os=linux ;;
  macOS) os=darwin ;;
  *) die "$runner_words" ;;
esac
case ${RUNNER_ARCH:-} in
  X64) arch=x64 ;;
  ARM64) arch=arm64 ;;
  *) die "$runner_words" ;;
esac
target=$os-$arch

requested=${INPUT_QUORUM_VERSION:-}
if [ -n "$requested" ] && ! valid_version "$requested"; then
  die "$PIN_WORDS_VERSION"
fi
read_pin "$root/quorum.pin" || exit 1
version=${requested:-$PIN_VERSION}

if [ "$version" = "$PIN_VERSION" ]; then
  digest_var=PIN_DIGEST_${target//-/_}
  expected=${!digest_var}
else
  command -v gh > /dev/null 2>&1 ||
    die 'quorum-action needs the GitHub CLI to verify a quorum release it does not pin: install gh, or leave quorum-version empty.'
fi

base=$RUNNER_TEMP/quorum-action
mkdir -p "$base"
stage=$(mktemp -d "$base/download.XXXXXX")
trap 'rm -rf "$stage"' EXIT
fetch_quorum "$version" "$target" "$stage" || exit 1
downloaded=$stage/quorum-$target

if [ "$version" = "$PIN_VERSION" ]; then
  check_digest "$downloaded" "$target" "$expected" || exit 1
  checked="its SHA-256 the Action's pin"
else
  verify_attestation "$downloaded" "$version" "$target" || exit 1
  checked='its attestation verified'
fi

bin_dir=$base/bin
mkdir -p "$bin_dir"
install -m 0755 "$downloaded" "$bin_dir/quorum"
reported=$("$bin_dir/quorum" --version 2> /dev/null) || reported=''
if [ "$reported" != "quorum $version" ]; then
  rm -f "$bin_dir/quorum"
  die "quorum --version did not print quorum $version: nothing was installed."
fi

summary="quorum $version, $target, $checked"
printf '%s\n' "$bin_dir" >> "$GITHUB_PATH"
printf 'quorum-version=%s\ntarget=%s\n' "$version" "$target" >> "$GITHUB_OUTPUT"
printf '%s\n' "$summary" >> "$GITHUB_STEP_SUMMARY"
printf '%s\n' "$summary"
