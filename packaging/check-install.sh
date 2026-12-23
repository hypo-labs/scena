#!/usr/bin/env bash
# Exercise the public installer against a locally built release archive.
set -euo pipefail

archive=$1
archive_name=${archive##*/}
if [[ ! $archive_name =~ ^scena-([0-9]+\.[0-9]+\.[0-9]+)-(linux|macos)-(x86_64|aarch64)\.tar\.gz$ ]]; then
  printf 'Unexpected release archive name: %s\n' "$archive_name" >&2
  exit 1
fi
version=${BASH_REMATCH[1]}
work=$(mktemp -d "${TMPDIR:-/tmp}/scena-check-install.XXXXXXXX")
export SCENA_BIN_DIR="$work/bin"
export SCENA_SKILLS_DIR="$work/skills"
export SCENA_PROFILE="$work/profile"
export SCENA_CONFIG="$work/config.json"
export SCENA_TEST_TAG="v$version"
export SCENA_TEST_ASSET="$archive_name"
export SCENA_TEST_RELEASE="$work/release"
unset SCENA_REF SCENA_BOARD_LINK

cleanup() {
  if [[ -x "$SCENA_BIN_DIR/scena" ]]; then
    "$SCENA_BIN_DIR/scena" stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT

mkdir -p "$SCENA_TEST_RELEASE" "$SCENA_SKILLS_DIR/other" "$work/mock" "$work/managed"
cp "$archive" "$SCENA_TEST_RELEASE/"
tar -xzf "$archive" -C "$work"
diff -r .agents/skills/scena-self-host "$work/${archive_name%.tar.gz}/skills/scena-self-host"
(
  cd "$SCENA_TEST_RELEASE"
  if [[ $(uname -s) = Darwin ]]; then
    shasum -a 256 "$archive_name"
  else
    sha256sum "$archive_name"
  fi
) > "$SCENA_TEST_RELEASE/SHA256SUMS"
cp "$SCENA_TEST_RELEASE/SHA256SUMS" "$work/good-checksums"
mkdir "$SCENA_SKILLS_DIR/scena-self-host"
touch "$work/managed/keep" "$SCENA_SKILLS_DIR/other/keep" "$SCENA_SKILLS_DIR/scena-self-host/keep"
ln -s "$work/managed" "$SCENA_SKILLS_DIR/scena"
cat > "$work/mock/curl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
output=''
url=''
while [[ $# -gt 0 ]]; do
  case $1 in
    -o) output=$2; shift ;;
    -w|--retry) shift ;;
    https://*) url=$1 ;;
    -*) ;;
    *) exit 2 ;;
  esac
  shift
done
base=https://github.com/hypo-labs/scena/releases
case "$url" in
  "$base/latest") printf '%s/tag/%s' "$base" "$SCENA_TEST_TAG" ;;
  "$base/download/$SCENA_TEST_TAG/$SCENA_TEST_ASSET"|"$base/download/$SCENA_TEST_TAG/SHA256SUMS")
    cp "$SCENA_TEST_RELEASE/${url##*/}" "$output"
    ;;
  *) printf 'Unexpected URL: %s\n' "$url" >&2; exit 1 ;;
esac
MOCK
chmod +x "$work/mock/curl"

install_scena() {
  PATH="$work/mock:$PATH" NO_COLOR=1 bash ./install.sh "$@"
}

install_scena > "$work/binary-only-install"
grep -Fq 'npx skills add hypo-labs/scena --skill scena' "$work/binary-only-install"
grep -Fq 'scena start' "$work/binary-only-install"
test "$("$SCENA_BIN_DIR/scena" --version)" = "scena $version"
test -L "$SCENA_SKILLS_DIR/scena"
test -f "$work/managed/keep"
test -f "$SCENA_SKILLS_DIR/scena-self-host/keep"

if install_scena --with-skill > "$work/symlink-error" 2>&1; then
  printf 'Installer replaced a managed symlink.\n' >&2
  exit 1
fi
grep -q 'Skill destination is a symlink' "$work/symlink-error"
test -L "$SCENA_SKILLS_DIR/scena"

cp "$SCENA_BIN_DIR/scena" "$work/original-binary"
printf '%064d  %s\n' 0 "$archive_name" > "$SCENA_TEST_RELEASE/SHA256SUMS"
if install_scena > "$work/checksum-error" 2>&1; then
  printf 'Installer accepted an invalid checksum.\n' >&2
  exit 1
fi
grep -q 'Checksum verification failed' "$work/checksum-error"
cmp "$work/original-binary" "$SCENA_BIN_DIR/scena"
test -L "$SCENA_SKILLS_DIR/scena"
cp "$work/good-checksums" "$SCENA_TEST_RELEASE/SHA256SUMS"

cat > "$work/mock/gh" <<'MOCK'
#!/usr/bin/env bash
set -eu
test "$1 $2" = "attestation verify"
test "${3##*/}" = "$SCENA_TEST_ASSET"
test ! -e "${3%.tar.gz}"
shift 3
test "$*" = "--repo hypo-labs/scena --signer-workflow hypo-labs/scena/.github/workflows/release.yml --source-ref refs/heads/main --deny-self-hosted-runners --source-digest $SCENA_SOURCE_SHA"
test "$SCENA_TEST_ATTEST" = pass
MOCK
chmod +x "$work/mock/gh"
export SCENA_SOURCE_SHA=1111111111111111111111111111111111111111
export SCENA_TEST_ATTEST=fail
if install_scena --verify-provenance > "$work/rejected" 2>&1; then
  printf 'Installer accepted unverified provenance.\n' >&2
  exit 1
fi
grep -q 'Could not verify provenance' "$work/rejected"
cmp "$work/original-binary" "$SCENA_BIN_DIR/scena"
test -L "$SCENA_SKILLS_DIR/scena"
export SCENA_TEST_ATTEST=pass
install_scena --verify-provenance > "$work/verified"
unset SCENA_SOURCE_SHA SCENA_TEST_ATTEST

rm -- "$SCENA_SKILLS_DIR/scena"
mkdir "$SCENA_SKILLS_DIR/scena"
touch "$SCENA_SKILLS_DIR/scena/obsolete"
SCENA_REF="$SCENA_TEST_TAG" install_scena --with-skill > "$work/skill-install"
grep -Fq 'ask it to open a sample Scena review' "$work/skill-install"
test ! -e "$SCENA_SKILLS_DIR/scena/obsolete"
test -f "$SCENA_SKILLS_DIR/other/keep"
test -f "$SCENA_SKILLS_DIR/scena-self-host/keep"
skill="$SCENA_SKILLS_DIR/scena"
diff -r .agents/skills/scena "$skill"
test -f "$skill/references/first-review.md"
test -f "$skill/assets/document/index.html"
test -f "$skill/assets/interactive/index.html"

"$SCENA_BIN_DIR/scena" start --local --headless --no-browser --json > "$work/start"
grep -q '"review_id"' "$work/start"
grep -Eq '"review_url"[[:space:]]*:[[:space:]]*"http://127\.0\.0\.1:[0-9]+/reviews/' "$work/start"

cp tests/fixtures/proposal.html "$work/proposal.html"
"$SCENA_BIN_DIR/scena" open "$work/proposal.html" --no-browser > "$work/open"
grep -q '^Review URL http://' "$work/open"
"$SCENA_BIN_DIR/scena" stop
printf 'Installation and local review passed for %s.\n' "$archive_name"
