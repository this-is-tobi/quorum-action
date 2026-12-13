#!/usr/bin/env bash
# Writes quorum.pin and checks it. The binary of each target is downloaded, and it must carry a build attestation
# of quorum's cd.yml; `check` also holds it to the SHA-256 the pin has for it, and `write` takes that SHA-256.
# The download, the digest and the attestation are pin-lib.sh's, which install.sh runs too.
#
#   pin.sh write <version>   verifies the four binaries of the release, then writes quorum.pin
#   pin.sh check             checks quorum.pin against the four binaries
#
# gh reads its token from GH_TOKEN.
set -euo pipefail

here=${BASH_SOURCE[0]}
case $here in
  */*) here=${here%/*} ;;
  *) here=. ;;
esac
root=$(cd "$here/.." && pwd)
# shellcheck source=scripts/pin-lib.sh
. "$here/pin-lib.sh"

targets=(linux-x64 linux-arm64 darwin-x64 darwin-arm64)
pin_header='# quorum.pin: the quorum release this commit of quorum-action runs, and the SHA-256 of each binary.
# renovate: datasource=github-release-attachments depName=this-is-tobi/quorum
'

die() {
  pin_fail "$1"
  exit 1
}

usage() {
  die 'usage: pin.sh write <version>, or pin.sh check'
}

# gh is what verifies the attestation: without it, the one sentence for a missing attestation would be false.
need_gh() {
  command -v gh > /dev/null 2>&1 || die 'pin.sh needs the GitHub CLI to verify a build attestation: install gh.'
}

# The downloads go to a directory of their own, removed on exit.
make_stage() {
  stage=$(mktemp -d "${TMPDIR:-/tmp}/quorum-pin.XXXXXX")
  trap 'rm -rf "$stage"' EXIT
}

write_pin() {
  local version=$1 target file digest body=''
  valid_version "$version" || die "$PIN_WORDS_VERSION"
  need_gh
  make_stage
  for target in "${targets[@]}"; do
    file=$stage/quorum-$target
    fetch_quorum "$version" "$target" "$stage" || exit 1
    verify_attestation "$file" "$version" "$target" || exit 1
    digest=$(digest_of "$file") || exit 1
    body+="$target $version $digest"$'\n'
  done
  # The new pin is made beside the old one, so that moving it over the old one is a rename: the pin is the old
  # one, or the new one, and never half of either.
  staged=$(mktemp "$root/quorum.pin.XXXXXX")
  trap 'rm -rf "$stage" "$staged"' EXIT
  printf '%s%s' "$pin_header" "$body" > "$staged"
  chmod 0644 "$staged"
  mv -f "$staged" "$root/quorum.pin"
}

check_pin() {
  local target file digest_var
  need_gh
  read_pin "$root/quorum.pin" || exit 1
  make_stage
  for target in "${targets[@]}"; do
    file=$stage/quorum-$target
    digest_var=PIN_DIGEST_${target//-/_}
    fetch_quorum "$PIN_VERSION" "$target" "$stage" || exit 1
    check_digest "$file" "$target" "${!digest_var}" || exit 1
    verify_attestation "$file" "$PIN_VERSION" "$target" || exit 1
    printf 'quorum.pin: %s %s, its SHA-256 and attestation checked\n' "$target" "$PIN_VERSION"
  done
}

case ${1-} in
  write)
    [ $# -eq 2 ] || usage
    write_pin "$2"
    ;;
  check)
    [ $# -eq 1 ] || usage
    check_pin
    ;;
  *) usage ;;
esac
