#!/usr/bin/env bash
set -euo pipefail

manifest_field() {
  awk -F '"' -v key="$1" '$1 == key " = " { print $2; exit }' Cargo.toml
}

release_tag() {
  awk '/^## v/ { print $2; exit }' "$@"
}

version=$(manifest_field version)
rust_version=$(manifest_field rust-version)
tag=$(release_tag CHANGELOG.md)
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || $tag != "v$version" ]]; then
  printf 'The newest release heading in CHANGELOG.md must be "## v%s".\n' "$version" >&2
  exit 1
fi
if [[ ! $rust_version =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]]; then
  printf 'Cargo.toml must declare a Rust version.\n' >&2
  exit 1
fi
awk -v heading="## $tag" '
  $0 == heading { notes = 1; next }
  notes && /^## / { exit }
  notes { print }
' CHANGELOG.md > release-notes.md
if ! grep -q '[^[:space:]]' release-notes.md; then
  printf 'CHANGELOG.md must contain release notes for %s.\n' "$tag" >&2
  exit 1
fi

publish=false
if [[ $GITHUB_EVENT_NAME == workflow_dispatch ]]; then
  if [[ ${GITHUB_REF:-} != refs/heads/main || ${REQUESTED_RELEASE_TAG:-} != "$tag" ]]; then
    printf 'Dispatch Release from main with tag %s.\n' "$tag" >&2
    exit 1
  fi
  publish=true
elif [[ $GITHUB_EVENT_NAME == push && -n ${BEFORE_SHA:-} ]]; then
  previous_changelog=$(git show "$BEFORE_SHA:CHANGELOG.md" 2>/dev/null || true)
  previous_tag=$(release_tag <<< "$previous_changelog")
  if [[ $tag != "$previous_tag" ]]; then
    publish=true
  fi
fi
printf 'version=%s\ntag=%s\nrust-version=%s\npublish=%s\n' \
  "$version" "$tag" "$rust_version" "$publish" >> "$GITHUB_OUTPUT"
