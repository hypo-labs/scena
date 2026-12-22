#!/usr/bin/env bash
# Builds app/dist/Scena.app, with the Scena CLI of this checkout inside.
#
#   ./mac/bundle.sh            a release build, signed for this Mac
#   ./mac/bundle.sh --debug    a development build, quicker to make
#   ./mac/bundle.sh --open     the same as the first, then opens it
#
# SIGN_IDENTITY names a Developer ID certificate, to give the app to others.
set -euo pipefail
cd "$(dirname "$0")/.."
profile=release flags=(--release) open=
for arg in "$@"; do
  case $arg in
    --debug) profile=debug flags=() ;;
    --open) open=1 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done
# The CLI carries the review interface, which has to be built first.
if [[ ! -f ../web/dist/index.html ]]; then
  npm --prefix ../web ci
  npm --prefix ../web run build
fi
cargo build --locked ${flags[@]+"${flags[@]}"}
# This folder's toolchain is recent enough for the CLI too.
cargo build --locked ${flags[@]+"${flags[@]}"} --manifest-path ../Cargo.toml --target-dir ../target

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
next=$work/Scena.app
mkdir -p "$next/Contents/MacOS" "$next/Contents/Resources" "$work/Scena.iconset" dist
cp "target/$profile/scena-app" "$next/Contents/MacOS/scena-app"
cp "../target/$profile/scena" "$next/Contents/MacOS/scena"
cp mac/Info.plist "$next/Contents/Info.plist"
cp assets/fonts/*-ofl.txt "$next/Contents/Resources/"
for side in 16 32 128 256 512; do
  sips -z $side $side ../docs/brand/assets/scena-avatar-light.png \
    --out "$work/Scena.iconset/icon_${side}x$side.png" >/dev/null
  sips -z $((side * 2)) $((side * 2)) ../docs/brand/assets/scena-avatar-light.png \
    --out "$work/Scena.iconset/icon_${side}x$side@2x.png" >/dev/null
done
iconutil -c icns "$work/Scena.iconset" -o "$next/Contents/Resources/Scena.icns"
plutil -lint -s "$next/Contents/Info.plist"
stamp=(); [[ -n ${SIGN_IDENTITY:-} ]] && stamp=(--timestamp)
for file in "$next/Contents/MacOS/scena" "$next"; do
  codesign --force --options runtime ${stamp[@]+"${stamp[@]}"} --sign "${SIGN_IDENTITY:--}" "$file"
done
codesign --verify --strict --deep "$next"
# Swapped in whole: a copy that is running keeps its own files.
rm -rf dist/Scena.app
mv "$next" dist/Scena.app
echo "app/dist/Scena.app"
if [[ -n $open ]]; then open dist/Scena.app; fi
