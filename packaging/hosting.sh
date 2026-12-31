#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
export LC_ALL=C
umask 022

tag=${1:-}
digest=${2:-}
if [[ ! $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ || ( -n $digest && ! $digest =~ ^sha256:[0-9a-f]{64}$ ) ]]; then
  printf 'Usage: %s vX.Y.Z [sha256:DIGEST]\n' "$0" >&2
  exit 1
fi

image_repository=ghcr.io/hypo-labs/scena
image="$image_repository:$tag${digest:+@$digest}"
archive="scena-hosting-$tag.tar.gz"
mkdir -p target
stage=$(mktemp -d target/.hosting.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
mkdir -m 700 "$stage/recipe"

root="$stage/recipe"
# Keep the existing Compose entry point at the archive root.
install -m 644 deploy/authenticated/{.env.example,.gitignore,Caddyfile,auth.google.example.json,auth.oidc.example.json,compose.yaml,compose.external.yaml} "$root"
install -Dm 644 packaging/hosting-readme.md "$root/README.md"
install -Dm 644 deploy/authenticated/compose.yaml "$root/deploy/authenticated/compose.yaml"
install -Dm 644 deploy/authenticated/auth.oidc.example.json "$root/deploy/authenticated/auth.oidc.example.json"
install -Dm 644 deploy/kubernetes/postgres.yaml "$root/deploy/kubernetes/postgres.yaml"
install -Dm 644 deploy/postgres/after-restore.sql "$root/deploy/postgres/after-restore.sql"
install -Dm 644 deploy/fly/fly.toml "$root/deploy/fly/fly.toml"
install -Dm 644 deploy/fly/fly-prepare.toml "$root/deploy/fly/fly-prepare.toml"
install -Dm 644 deploy/portainer/compose.yaml "$root/deploy/portainer/compose.yaml"
install -Dm 644 deploy/private/compose.yaml "$root/deploy/private/compose.yaml"
install -Dm 644 deploy/theme/{compose.theme.yaml,compose.brand.yaml,orbit.css} -t "$root/deploy/theme"
install -Dm 644 deploy/theme/brand/{brand.json,icon.png,orbit.svg,orbit-dark.svg} -t "$root/deploy/theme/brand"
mkdir -p "$root/docs/misc"
install -m 644 docs/misc/howto-{artifact-storage,authenticated-hosting,canvas,fly,harden,hosted-review,local-review,postgres,start,portainer,self-host}.md "$root/docs/misc"
install -Dm 644 docs/architecture/adr/0003-isolated-preview.md "$root/docs/architecture/adr/0003-isolated-preview.md"
install -Dm 644 .agents/skills/scena/references/browser-preview.md "$root/.agents/skills/scena/references/browser-preview.md"

sed -i "s|^SCENA_IMAGE=.*|SCENA_IMAGE=$image|" "$root/.env.example"
sed -i "s|^  image = \"$image_repository:vX.Y.Z\"|  image = \"$image\"|" "$root"/deploy/fly/*.toml
printf '%s\n' "$image" > "$root/SCENA_IMAGE"

tar --sort=name --format=gnu --mtime=@0 --numeric-owner --owner=0 --group=0 \
  -C "$root" -cf - . | gzip -n > "$stage/$archive"
mv -f -- "$stage/$archive" "target/$archive"
printf '%s\n' "target/$archive"
