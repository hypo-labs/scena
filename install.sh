#!/usr/bin/env bash
# Install or update Scena from a GitHub release. Compatible with macOS Bash 3.2.
set -euo pipefail

reset='' bold='' cyan='' green='' red=''
if [[ -t 1 && -z ${NO_COLOR:-} && ${TERM:-dumb} != dumb ]]; then
  reset=$'\033[0m' bold=$'\033[1m' cyan=$'\033[36m'
  green=$'\033[32m' red=$'\033[31m'
fi
info() { printf '  %s%s%s\n' "$cyan" "$*" "$reset"; }
fail() { printf '\n  %sError:%s %s\n' "$red" "$reset" "$*" >&2; exit 1; }
usage() {
  cat <<'HELP'
Usage: bash install.sh [--with-skill] [--verify-provenance] [--help]

Install or update Scena from a GitHub release.
Installs the binary only by default.

Options:
  --with-skill     Also install or update the global Scena skill and its starters
  --verify-provenance  Require a GitHub attestation from Scena's release workflow
  -h, --help       Show this help

Environment:
  SCENA_BIN_DIR     Binary destination (default: ~/.local/bin)
  SCENA_SKILLS_DIR  Skills parent directory for --with-skill (default: ~/.agents/skills)
  SCENA_REF         Release tag, such as v0.1.0 (default: latest)
  SCENA_SOURCE_SHA  Optional full commit SHA to require with --verify-provenance
  NO_COLOR          Disable colors
HELP
}
with_skill=false
verify=false
while [[ $# -gt 0 ]]; do
  case $1 in
    --with-skill) with_skill=true ;;
    --verify-provenance) verify=true ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Unknown argument: $1. Use --help." ;;
  esac
  shift
done

printf '\n  %sScena%s\n' "$bold" "$reset"
case $(uname -s) in
  Linux) platform=linux; checksum=(sha256sum) ;;
  Darwin) platform=macos; checksum=(shasum -a 256) ;;
  *) fail 'Supported systems: Linux and macOS.' ;;
esac
case $(uname -m) in
  x86_64) architecture=x86_64 ;;
  arm64|aarch64) architecture=aarch64 ;;
  *) fail 'Supported architectures: x86-64 and ARM64.' ;;
esac
for command in curl tar "${checksum[0]}"; do
  command -v "$command" >/dev/null 2>&1 || fail "Missing $command."
done

if [[ -n ${SCENA_SOURCE_SHA:-} ]]; then
  $verify || fail 'SCENA_SOURCE_SHA requires --verify-provenance.'
  [[ $SCENA_SOURCE_SHA =~ ^[0-9a-f]{40}$ ]] || fail 'Expected a full lowercase commit SHA.'
fi
if $verify; then
  command -v gh >/dev/null 2>&1 || fail 'Install GitHub CLI (gh) to verify provenance.'
fi

bin_dir=${SCENA_BIN_DIR:-"$HOME/.local/bin"}
skills_dir=${SCENA_SKILLS_DIR:-"$HOME/.agents/skills"}
[[ $bin_dir = /* ]] || fail 'SCENA_BIN_DIR must be an absolute path.'
if $with_skill; then
  [[ $skills_dir = /* ]] || fail 'SCENA_SKILLS_DIR must be an absolute path.'
  [[ ! -L "$skills_dir/scena" ]] || fail "Skill destination is a symlink: $skills_dir/scena. Update it through its skill manager or choose SCENA_SKILLS_DIR."
fi

release_repo=hypo-labs/scena
release_url="https://github.com/$release_repo/releases"
tag=${SCENA_REF:-latest}
if [[ $tag = latest || $tag = main ]]; then
  tag_url=$(curl -fsSLI --retry 3 -o /dev/null -w '%{url_effective}' "$release_url/latest") \
    || fail "Could not find the latest Scena release. See $release_url."
  tag=${tag_url#"$release_url/tag/"}
fi
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] \
  || fail "Expected a Scena release tag such as v0.1.0. See $release_url."
version=${tag#v}
package="scena-${version}-${platform}-${architecture}"
archive="$package.tar.gz"
download_url="$release_url/download/$tag"

work=$(mktemp -d "${TMPDIR:-/tmp}/scena-install.XXXXXXXX")
binary_stage=''
skill_stage=''
cleanup() {
  rm -rf -- "$work"
  [[ -z $binary_stage ]] || rm -f -- "$binary_stage"
  [[ -z $skill_stage ]] || rm -rf -- "$skill_stage"
  return 0
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

info "Downloading $archive"
curl -fsSL --retry 3 -o "$work/$archive" "$download_url/$archive" \
  || fail "Could not download $archive. See $release_url."
curl -fsSL --retry 3 -o "$work/SHA256SUMS" "$download_url/SHA256SUMS" \
  || fail "Could not download checksums for $tag."
expected=$(awk -v archive="$archive" '$2 == archive { print $1 }' "$work/SHA256SUMS")
actual=$("${checksum[@]}" "$work/$archive")
[[ $expected =~ ^[0-9a-f]{64}$ && ${actual%% *} = "$expected" ]] \
  || fail "Checksum verification failed for $archive."
if $verify; then
  attestation_repo=$release_repo
  case $tag in
    v0.6.1|v0.7.0) attestation_repo=vmarcosp/scena ;;
  esac
  policy=(--repo "$attestation_repo" --signer-workflow "$attestation_repo/.github/workflows/release.yml"
    --source-ref refs/heads/main --deny-self-hosted-runners)
  if [[ -n ${SCENA_SOURCE_SHA:-} ]]; then
    policy+=(--source-digest "$SCENA_SOURCE_SHA")
  fi
  gh attestation verify "$work/$archive" "${policy[@]}" \
    || fail "Could not verify provenance for $archive. Check gh authentication and the release version."
fi
tar -xzf "$work/$archive" -C "$work" || fail "Could not extract $archive."
binary="$work/$package/bin/scena"
installed_version=$("$binary" --version) || fail "Could not run the Scena binary for $platform/$architecture."
[[ $installed_version = "scena $version" ]] || fail "The archive did not contain Scena $version."

mkdir -p -- "$bin_dir"
[[ ! -d "$bin_dir/scena" ]] || fail "Binary destination is a directory: $bin_dir/scena."
binary_stage=$(mktemp "$bin_dir/.scena.XXXXXXXX")
install -m 755 "$binary" "$binary_stage"
if $with_skill; then
  skill="$work/$package/skills/scena"
  for file in SKILL.md assets/document/index.html assets/interactive/index.html; do
    [[ -f "$skill/$file" ]] || fail "The archive is missing skills/scena/$file."
  done
  mkdir -p -- "$skills_dir"
  skill_stage=$(mktemp -d "$skills_dir/.scena.XXXXXXXX")
  cp -R "$skill/." "$skill_stage/"
  chmod 755 "$skill_stage"
  [[ ! -L "$skills_dir/scena" ]] || fail "Skill destination is a symlink: $skills_dir/scena."
  rm -rf -- "$skills_dir/scena"
  mv -- "$skill_stage" "$skills_dir/scena"
  skill_stage=''
fi
mv -f -- "$binary_stage" "$bin_dir/scena"
binary_stage=''
printf '\n  %sInstalled %s%s\n' "$green" "$installed_version" "$reset"
printf '  Binary  %s\n' "$bin_dir/scena"
if $with_skill; then
  printf '  Skill   %s/scena\n' "$skills_dir"
else
  printf '\n  Install the skill separately:\n    npx skills add hypo-labs/scena --skill scena\n'
fi
printf '\n'
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) printf '  Add this to your shell profile:\n    export PATH=%q:"$PATH"\n\n' "$bin_dir" ;;
esac
if $with_skill; then
  printf '  Restart your agent, then ask it to open a sample Scena review.\n'
fi
if "$bin_dir/scena" start --help >/dev/null 2>&1; then
  printf '  Open the sample in the terminal wizard with scena start.\n'
else
  printf '  Open an HTML file with scena open <file>.\n'
fi
printf '  Run this installer again with the same options to update.\n\n'
