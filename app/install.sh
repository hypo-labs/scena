#!/usr/bin/env bash
# Builds the Scena desktop app from source and installs it on this Mac.
# Compatible with macOS Bash 3.2.
#
#   ./install.sh            from a checkout: builds it and installs Scena.app
#   ./install.sh --open     the same, then opens it
#
# Without a checkout, the same file fetches one:
#
#   curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/app/install.sh | bash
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
Usage: bash install.sh [--open] [--debug] [--help]

Build the Scena desktop app from source and install it on this Mac.
The app carries its own Scena command line, so nothing else is installed.

Options:
  --open      Open the app when it is installed
  --debug     A development build, quicker to make and slower to run
  -h, --help  Show this help

Environment:
  SCENA_APP_DIR   Where Scena.app goes (default: /Applications, or ~/Applications
                  when that cannot be written)
  SCENA_APP_REF   Branch or tag to build when there is no checkout (default: main)
  SCENA_APP_REPO  Repository to fetch (default: https://github.com/hypo-labs/scena.git)
  SCENA_APP_SRC   Where the source is kept between installs
                  (default: ~/Library/Caches/co.hypolabs.scena/source)
  SIGN_IDENTITY   A Developer ID certificate, to sign the app for other Macs
  NO_COLOR        Disable colors
HELP
}

open_after=false
build=()
while [[ $# -gt 0 ]]; do
  case $1 in
    --open) open_after=true ;;
    --debug) build=(--debug) ;;
    --help|-h) usage; exit 0 ;;
    *) fail "Unknown argument: $1. Use --help." ;;
  esac
  shift
done

printf '\n  %sScena for macOS%s\n\n' "$bold" "$reset"

[[ $(uname -s) == Darwin ]] || fail "The desktop app runs on macOS only."
major=$(sw_vers -productVersion | cut -d. -f1)
[[ $major -ge 14 ]] || fail "The desktop app needs macOS 14 or later. This Mac has $(sw_vers -productVersion)."

# What the build needs, each with the one command that gets it. Nothing is installed here.
missing=''
need() {
  command -v "$1" >/dev/null 2>&1 || missing="$missing
    $1: $2"
}
xcode-select -p >/dev/null 2>&1 || missing="$missing
    Xcode command line tools: xcode-select --install"
need git "xcode-select --install"
need cargo "https://rustup.rs"
need rustup "https://rustup.rs (the app pins its own Rust version)"
need npm "https://nodejs.org, or brew install node"
[[ -z $missing ]] || fail "Install these first, then run this again:$missing"

# From a checkout this file sits beside mac/bundle.sh. Piped from the web it has no folder.
here=''
if [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} ]]; then
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fi
if [[ -n $here && -f $here/mac/bundle.sh ]]; then
  app=$here
  info "Building from $(cd "$app/.." && pwd)"
else
  repo=${SCENA_APP_REPO:-https://github.com/hypo-labs/scena.git}
  ref=${SCENA_APP_REF:-main}
  src=${SCENA_APP_SRC:-$HOME/Library/Caches/co.hypolabs.scena/source}
  info "Fetching $ref from $repo"
  if [[ -d $src/.git ]]; then
    git -C "$src" remote set-url origin "$repo"
    git -C "$src" fetch --quiet --depth 1 origin "$ref"
    git -C "$src" checkout --quiet --detach FETCH_HEAD
  else
    mkdir -p "$(dirname "$src")"
    git clone --quiet --depth 1 --branch "$ref" "$repo" "$src"
  fi
  app=$src/app
  [[ -f $app/mac/bundle.sh ]] || fail "$ref has no desktop app yet. Name a branch that has it with SCENA_APP_REF."
fi

# What the build prints is kept, and shown only when it fails.
log=$(mktemp -t scena-install)
# Runs one step of the build. While it runs, a terminal shows how long it has taken and
# what it is doing now. Elsewhere the step is named once.
step() {
  local says=$1 began=$SECONDS now last pid
  shift
  "$@" >>"$log" 2>&1 &
  pid=$!
  if [[ -t 1 ]]; then
    while kill -0 "$pid" 2>/dev/null; do
      now=$((SECONDS - began))
      # The crate being compiled, or whatever else was printed last.
      last=$(tail -n 1 "$log" 2>/dev/null | tr -d '\r' | sed -e 's/^ *//' | cut -c1-48)
      printf '\r\033[K  %s%s%s  %dm %02ds  %s' "$cyan" "$says" "$reset" \
        $((now / 60)) $((now % 60)) "$last"
      sleep 1
    done
    printf '\r\033[K'
  else
    info "$says"
  fi
  if ! wait "$pid"; then
    tail -n 40 "$log" >&2
    fail "$says did not finish. All it printed is in $log"
  fi
  now=$((SECONDS - began))
  printf '  %s%s%s  %dm %02ds\n' "$green" "$says" "$reset" $((now / 60)) $((now % 60))
}

info "The first build takes 5 to 10 minutes. Later ones take about one"
# The review interface is built again: one left from an older checkout would be stale.
step "Fetching the review interface's packages" npm --prefix "$app/../web" ci
step "Building the review interface" npm --prefix "$app/../web" run build
step "Building the app and the command line" "$app/mac/bundle.sh" ${build[@]+"${build[@]}"}
rm -f "$log"
built=$app/dist/Scena.app
[[ -d $built ]] || fail "The build finished without an app."

dest=${SCENA_APP_DIR:-}
if [[ -z $dest ]]; then
  dest=/Applications
  [[ -w $dest ]] || dest=$HOME/Applications
fi
mkdir -p "$dest"
[[ -w $dest ]] || fail "$dest cannot be written. Name another folder with SCENA_APP_DIR."

# Swapped in whole, so that a copy that is running keeps its own files until it is closed.
next=$dest/.Scena.app.installing
rm -rf "$next"
ditto "$built" "$next"
rm -rf "$dest/Scena.app"
mv "$next" "$dest/Scena.app"
codesign --verify --strict --deep "$dest/Scena.app" || fail "The installed app does not verify."

version=$("$dest/Scena.app/Contents/MacOS/scena" --version 2>/dev/null || true)
printf '\n  %sInstalled%s %s\n' "$green" "$reset" "$dest/Scena.app"
[[ -z $version ]] || info "With $version inside"
if pgrep -xq scena-app; then
  info "Scena is open. Quit it and open it again to use this version"
fi
if ! command -v claude >/dev/null 2>&1 && ! command -v codex >/dev/null 2>&1; then
  info "The chat needs a coding agent on this Mac, such as Claude Code or Codex"
fi
if $open_after; then
  open "$dest/Scena.app"
else
  info "Open it with: open \"$dest/Scena.app\""
fi
