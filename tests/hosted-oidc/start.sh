#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    printf 'Usage: %s <new-private-run-directory>\n' "$0" >&2
    exit 2
fi

umask 077
mkdir -m 700 -- "$1"
run=$(cd -- "$1" && pwd -P)
tag="scena-oidc-$(openssl rand -hex 6)"
backend_port=${SCENA_QA_BACKEND_PORT:-19877}
app_port=${SCENA_QA_APP_PORT:-18443}
preview_port=${SCENA_QA_PREVIEW_PORT:-18444}
issuer_port=${SCENA_QA_ISSUER_PORT:-18445}
issuer_address=127.0.0.1
if [[ ${SCENA_QA_COMPOSE:-0} == 1 || ${SCENA_QA_DOCKER_BRIDGE:-0} == 1 ]]; then
    issuer_address=$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')
fi
app="https://localhost:$app_port"
preview="https://127.0.0.2:$preview_port"
if [[ ${SCENA_QA_COMPOSE:-0} == 1 ]]; then
    app=https://reviews.localhost
    preview=https://preview.localhost
    backend_port=8787
fi
issuer="https://$issuer_address:$issuer_port/realms/scena"

printf '%s\n' "$tag" > "$run/container-prefix"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 \
    -keyout "$run/ca.key" -out "$run/ca.pem" -subj '/CN=Scena OIDC QA' \
    -addext 'basicConstraints=critical,CA:TRUE' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' > "$run/openssl.log" 2>&1
openssl req -newkey rsa:2048 -nodes -sha256 \
    -keyout "$run/tls.key" -out "$run/tls.csr" -subj '/CN=localhost' \
    >> "$run/openssl.log" 2>&1
cat > "$run/tls.ext" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,DNS:reviews.localhost,DNS:preview.localhost,IP:127.0.0.2,IP:$issuer_address
EXT
openssl x509 -req -sha256 -days 2 -in "$run/tls.csr" \
    -CA "$run/ca.pem" -CAkey "$run/ca.key" -CAcreateserial \
    -extfile "$run/tls.ext" -out "$run/tls.pem" >> "$run/openssl.log" 2>&1

python3 - "$run" "$app" "$preview" "$issuer" "$backend_port" <<'PY'
import json
import pathlib
import secrets
import sys

directory, app, preview, issuer, backend = sys.argv[1:]
run = pathlib.Path(directory)
client_secret = secrets.token_urlsafe(36)
accounts = [
    {
        "username": username,
        "email": f"{username}@example.test",
        "firstName": name,
        "lastName": "Reviewer",
        "enabled": True,
        "emailVerified": True,
        "credentials": [
            {"type": "password", "value": secrets.token_urlsafe(18), "temporary": False}
        ],
    }
    for username, name in [("owner", "Morgan"), ("requester", "Avery")]
]
realm = {
    "realm": "scena",
    "enabled": True,
    "sslRequired": "all",
    "registrationAllowed": False,
    "resetPasswordAllowed": False,
    "users": accounts,
    "clients": [
        {
            "clientId": "scena",
            "secret": client_secret,
            "publicClient": False,
            "protocol": "openid-connect",
            "standardFlowEnabled": True,
            "directAccessGrantsEnabled": False,
            "redirectUris": [f"{app}/auth/callback/local"],
            "attributes": {"pkce.code.challenge.method": "S256"},
        }
    ],
}
(run / "scena-realm.json").write_text(json.dumps(realm))
(run / "oidc-secret").write_text(client_secret + "\n")
(run / "auth.json").write_text(json.dumps({
    "ca_file": str(run / "ca.pem"),
    "providers": [{
        "id": "local",
        "label": "Local test account",
        "issuer": issuer,
        "client_id": "scena",
        "client_secret_file": str(run / "oidc-secret"),
    }],
}))
(run / "origins.json").write_text(json.dumps({
    "app": app, "preview": preview, "issuer": issuer, "backend": f"127.0.0.1:{backend}",
}))
(run / "Caddyfile").write_text(f"""
{{
    admin off
    auto_https disable_redirects
}}
{app} {{
    bind 127.0.0.1
    tls /qa/tls.pem /qa/tls.key
    reverse_proxy 127.0.0.1:{backend}
}}
{preview} {{
    bind {"127.0.0.1" if preview == "https://preview.localhost" else "127.0.0.2"}
    tls /qa/tls.pem /qa/tls.key
    reverse_proxy 127.0.0.1:{backend}
}}
""")
PY

# Keycloak reads these as UID 1000. The host run directory remains private.
chmod 444 "$run/scena-realm.json" "$run/tls.pem" "$run/tls.key"
container_started=false
cleanup() {
    if [[ "$container_started" == true ]]; then
        docker rm -f "$tag-issuer" "$tag-proxy" >/dev/null 2>&1 || true
    fi
}
trap cleanup EXIT

docker run --detach --rm --name "$tag-issuer" \
    --publish "$issuer_address:$issuer_port:8443" \
    --mount "type=bind,src=$run/scena-realm.json,dst=/opt/keycloak/data/import/scena-realm.json,readonly" \
    --mount "type=bind,src=$run/tls.pem,dst=/qa/tls.pem,readonly" \
    --mount "type=bind,src=$run/tls.key,dst=/qa/tls.key,readonly" \
    quay.io/keycloak/keycloak:26.8.2 start-dev --import-realm \
    --hostname "${issuer%/realms/scena}" \
    --https-certificate-file /qa/tls.pem --https-certificate-key-file /qa/tls.key >/dev/null
container_started=true
docker run --detach --rm --name "$tag-proxy" --network host \
    --mount "type=bind,src=$run/Caddyfile,dst=/etc/caddy/Caddyfile,readonly" \
    --mount "type=bind,src=$run/tls.pem,dst=/qa/tls.pem,readonly" \
    --mount "type=bind,src=$run/tls.key,dst=/qa/tls.key,readonly" \
    caddy:2.11.2-alpine >/dev/null
# Allow a cold Keycloak to complete its database migration. The final request
# can take up to five seconds after the retry deadline.
curl --fail --silent --show-error --cacert "$run/ca.pem" --noproxy '*' \
    --connect-timeout 3 --max-time 5 --retry 180 --retry-max-time 175 \
    --retry-all-errors --retry-delay 1 \
    "$issuer/.well-known/openid-configuration" -o "$run/discovery.json" \
    2> "$run/discovery.log" || {
        docker logs "$tag-issuer" >&2
        cat "$run/discovery.log" >&2
        exit 1
    }
trap - EXIT
printf 'App %s\nPreview %s\nIssuer %s\nRun %s\n' "$app" "$preview" "$issuer" "$run"
printf 'Stop both containers with: docker rm -f %s-issuer %s-proxy\n' "$tag" "$tag"
