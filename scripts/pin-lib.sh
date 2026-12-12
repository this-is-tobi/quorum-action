# shellcheck shell=bash
# shellcheck disable=SC2034 # the words and the PIN_ variables are read by the scripts that source this file
#
# The reader of quorum.pin and the checks of a quorum release binary, sourced by install.sh and pin.sh.
# It runs nothing when sourced. Each function that fails prints one ::error:: line on stderr, so that a
# value printed on stdout can be captured, and returns 1.

PIN_REPO=this-is-tobi/quorum
PIN_SIGNER_WORKFLOW=this-is-tobi/quorum/.github/workflows/cd.yml
PIN_RELEASE_URL=https://github.com/this-is-tobi/quorum/releases/download
PIN_WORDS_VERSION='quorum-version must be three numbers separated by dots, such as 0.21.0.'
PIN_WORDS_PIN='quorum.pin is not one quorum-action writes.'

pin_fail() {
  printf '::error::%s\n' "$1" >&2
  return 1
}

valid_version() {
  [[ ${1-} =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
}

# pin_parse <file>: reads the pin against one pattern, line by line, and never sources it. The pin must hold
# each of the four targets once, all of one version. It sets PIN_VERSION and PIN_DIGEST_<target>, the dashes
# of the target as underscores, only when the whole file is valid.
pin_parse() {
  local file=$1 line target version digest
  local line_re='^(linux-x64|linux-arm64|darwin-x64|darwin-arm64) ([0-9]+\.[0-9]+\.[0-9]+) ([0-9a-f]{64})$'
  local seen=' ' entries='' count=0 pin_version=''
  [ -f "$file" ] && [ -r "$file" ] || return 1
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in '' | '#'*) continue ;; esac
    [[ $line =~ $line_re ]] || return 1
    target=${BASH_REMATCH[1]}
    version=${BASH_REMATCH[2]}
    digest=${BASH_REMATCH[3]}
    case $seen in *" $target "*) return 1 ;; esac
    if [ -n "$pin_version" ] && [ "$pin_version" != "$version" ]; then
      return 1
    fi
    pin_version=$version
    seen="$seen$target "
    entries="$entries$target $digest"$'\n'
    count=$((count + 1))
  done < "$file"
  [ "$count" -eq 4 ] || return 1
  PIN_VERSION=$pin_version
  while read -r target digest; do
    printf -v "PIN_DIGEST_${target//-/_}" '%s' "$digest"
  done <<< "$entries"
}

# read_pin <file>: sets PIN_VERSION and PIN_DIGEST_<target>, or fails with the pin's words.
read_pin() {
  if ! pin_parse "$1"; then
    pin_fail "$PIN_WORDS_PIN"
    return 1
  fi
}

# fetch_quorum <version> <target> <dir>: downloads the release binary into <dir>/quorum-<target>.
fetch_quorum() {
  local version=$1 target=$2 dir=$3
  if ! valid_version "$version"; then
    pin_fail "$PIN_WORDS_VERSION"
    return 1
  fi
  if ! curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$dir/quorum-$target" "$PIN_RELEASE_URL/v$version/quorum-$target"; then
    pin_fail "The quorum $version binary for $target could not be downloaded: nothing was installed."
    return 1
  fi
}

# digest_of <file>: prints the SHA-256 of the file.
digest_of() {
  local output
  if command -v sha256sum > /dev/null 2>&1; then
    output=$(sha256sum "$1") || output=''
  elif command -v shasum > /dev/null 2>&1; then
    output=$(shasum -a 256 "$1") || output=''
  else
    output=''
  fi
  output=${output%% *}
  if [[ ! $output =~ ^[0-9a-f]{64}$ ]]; then
    pin_fail 'The SHA-256 of the quorum binary could not be computed: install sha256sum or shasum.'
    return 1
  fi
  printf '%s\n' "$output"
}

# check_digest <file> <target> <expected>: the file's SHA-256 must be the one quorum.pin holds.
check_digest() {
  local actual
  actual=$(digest_of "$1") || return 1
  if [ "$actual" != "$3" ]; then
    pin_fail "The quorum binary's SHA-256 is not the one quorum.pin holds for $2: nothing was installed."
    return 1
  fi
}

# verify_attestation <file> <version> <target>: the file must carry a build attestation of quorum's cd.yml.
# gh's own words are not printed: the one fixed sentence is the result.
verify_attestation() {
  if ! gh attestation verify "$1" --repo "$PIN_REPO" --signer-workflow "$PIN_SIGNER_WORKFLOW" \
    --source-ref refs/heads/main --deny-self-hosted-runners > /dev/null 2>&1; then
    pin_fail "The quorum $2 binary for $3 has no build attestation of this-is-tobi/quorum's cd.yml: nothing was installed."
    return 1
  fi
}
