#!/usr/bin/env bash
set -euo pipefail
archive=$1
image=$2
recipe=$(mktemp -d)
trap 'rm -rf -- "$recipe"' EXIT

tar -xzf "$archive" -C "$recipe"
test "$(stat -c %a "$recipe")" = 700
git init -q "$recipe"
for private in .env auth.json secrets/client-secret; do
  git -C "$recipe" check-ignore -q "$private"
  test ! -e "$recipe/$private"
done

test "$(cat "$recipe/SCENA_IMAGE")" = "$image"
compose=(docker compose --env-file "$recipe/.env.example" -f "$recipe/compose.yaml")
check_authenticated_config() {
  jq -e --arg image "$image" --arg recipe "$recipe" --arg profile "$1" '
    def read_only_bind($source; $target):
      any(.type == "bind" and .source == ($recipe + $source)
        and .target == $target and .read_only == true);
    def loopback_port($port):
      .host_ip == "127.0.0.1" and .target == $port
      and (.published | tostring) == ($port | tostring) and .protocol == "tcp";
    .services.scena as $scena
    | $scena.image == $image
    and ($scena.volumes | read_only_bind("/auth.json"; "/config/auth.json")
      and read_only_bind("/secrets"; "/secrets"))
    and (if $profile == "proxy" then
      (.services | keys == ["proxy", "scena"])
      and ($scena.ports // [] | length == 0)
      and (.services.proxy.ports | length == 2
        and any(loopback_port(80)) and any(loopback_port(443)))
    else
      (.services | keys == ["scena"])
      and ($scena.ports | length == 1 and all(loopback_port(8787)))
    end)
  '
}
"${compose[@]}" --profile proxy config --format json | check_authenticated_config proxy
external=("${compose[@]}" -f "$recipe/compose.external.yaml")
COMPOSE_PROFILES= "${external[@]}" config --format json | check_authenticated_config external

SCENA_IMAGE=$image SCENA_PUBLIC_URL=https://reviews.example.org \
  SCENA_PREVIEW_ORIGIN=https://preview.example.org SCENA_PROXY_NETWORK=scena-ingress \
  docker compose -f "$recipe/deploy/portainer/compose.yaml" config --format json \
  | jq -e --arg image "$image" '
    .services.scena.image == $image
    and (.services.scena.ports // [] | length == 0)
    and .networks.ingress.external == true
    and .networks.ingress.name == "scena-ingress"
  '
for config in "$recipe"/deploy/fly/{fly,fly-prepare}.toml; do
  grep -Fx "  image = \"$image\"" "$config"
done
for guide in README.md docs/misc/howto-{artifact-storage,authenticated-hosting,canvas,fly,harden,hosted-review,local-review,postgres,portainer,self-host,start}.md \
  docs/architecture/adr/0003-isolated-preview.md .agents/skills/scena/references/browser-preview.md deploy/kubernetes/postgres.yaml \
  deploy/postgres/after-restore.sql deploy/authenticated/auth.oidc.example.json; do
  test -s "$recipe/$guide"
done
python3 "$(dirname -- "${BASH_SOURCE[0]}")/check-links.py" "$recipe"

SCENA_IMAGE=$image PRIVATE_IP=127.0.0.1 APP_PORT=8787 PREVIEW_PORT=8788 \
  docker compose -f "$recipe/deploy/private/compose.yaml" config --format json \
  | jq -e --arg image "$image" '
    .services.scena | .image == $image
    and .environment.SCENA_PUBLIC_URL == "http://127.0.0.1:8787"
    and .environment.SCENA_PREVIEW_ORIGIN == "http://127.0.0.1:8788"
    and (.ports | length == 2 and all(.host_ip == "127.0.0.1" and .target == 8787))
  '

cp "$recipe/deploy/theme/orbit.css" "$recipe/theme.css"
"${compose[@]}" -f "$recipe/deploy/theme/compose.theme.yaml" config --format json |
  jq -e --arg source "$recipe/theme.css" '
    .services.scena | .environment.SCENA_THEME_FILE == "/etc/scena/theme.css"
    and any(.volumes[]; .source == $source and .target == "/etc/scena/theme.css" and .read_only)
  '

cp -R "$recipe/deploy/theme/brand" "$recipe/brand"
for file in icon.png orbit.svg orbit-dark.svg brand.json; do test -s "$recipe/brand/$file"; done
"${compose[@]}" -f "$recipe/deploy/theme/compose.brand.yaml" config --format json |
  jq -e --arg source "$recipe/brand" '
    .services.scena | .environment.SCENA_BRAND_FILE == "/etc/scena/brand/brand.json"
    and any(.volumes[]; .source == $source and .target == "/etc/scena/brand" and .read_only)
  '
