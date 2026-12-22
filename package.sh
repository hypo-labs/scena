#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export LC_ALL=C
umask 022

rust_target=$(rustc -vV | sed -n 's/^host: //p')
case "$(uname -s):$rust_target" in
  Linux:x86_64-unknown-linux-gnu|Linux:aarch64-unknown-linux-gnu) platform=linux ;;
  Darwin:x86_64-apple-darwin|Darwin:aarch64-apple-darwin) platform=macos ;;
  *) printf 'A native Linux (glibc) or macOS Rust toolchain is required.\n' >&2; exit 1 ;;
esac

npm --prefix web ci
npm --prefix web run build
cargo build --locked --release --target "$rust_target" --target-dir target

binary="target/$rust_target/release/scena"
version=$("$binary" --version)
package="scena-${version#scena }-${platform}-${rust_target%%-*}"
stage=$(mktemp -d target/.package.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT

mkdir -p "$stage/$package/bin"
install -m 755 "$binary" "$stage/$package/bin/scena"
./packaging/stage-docs.sh "$stage/$package"

if [[ $platform = linux ]]; then
  tar --sort=name --format=gnu --mtime=@0 --numeric-owner --owner=0 --group=0 \
    -C "$stage" -cf - "$package" | gzip -n > "$stage/$package.tar.gz"
else
  COPYFILE_DISABLE=1 tar -C "$stage" -cf - "$package" | gzip -n > "$stage/$package.tar.gz"
fi
mv -f -- "$stage/$package.tar.gz" "target/$package.tar.gz"
printf '%s\n' "target/$package.tar.gz"
