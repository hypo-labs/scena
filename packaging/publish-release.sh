#!/usr/bin/env bash
set -euo pipefail
tag=$1
notes=$2
assets=$3
image=$4
digests=$5
reference="$image:$tag"
version=${tag#v}

# Resolve annotated tags to their commit as well as lightweight tags.
tag_sha=$(git ls-remote --tags origin "refs/tags/$tag" "refs/tags/$tag^{}" | awk 'END { print $1 }')
if [[ -n $tag_sha && $tag_sha != "$GITHUB_SHA" ]]; then
  printf 'Tag %s already points to %s.\n' "$tag" "$tag_sha" >&2
  exit 1
fi

release=$(gh api --paginate --slurp "repos/$GITHUB_REPOSITORY/releases?per_page=100" \
  | jq -c --arg tag "$tag" 'first(.[][] | select(.tag_name == $tag)) // empty')
if [[ -n $release ]]; then
  if [[ $(jq -r .draft <<< "$release") = false ]]; then
    [[ $tag_sha = "$GITHUB_SHA" ]] || exit 1
    printf '%s is already published.\n' "$tag"
    exit 0
  fi
  if [[ $(jq -r .target_commitish <<< "$release") != "$GITHUB_SHA" ]]; then
    printf 'Draft release %s targets a different commit.\n' "$tag" >&2
    exit 1
  fi
fi

fixup=$(mktemp -d)
trap 'rm -rf -- "$fixup"' EXIT
hosting="scena-hosting-$tag.tar.gz"
archives=(
  "scena-$version-linux-x86_64.tar.gz" "scena-$version-linux-aarch64.tar.gz"
  "scena-$version-macos-x86_64.tar.gz" "scena-$version-macos-aarch64.tar.gz"
  "$hosting"
)
# Check all artifacts before modifying the registry or the release.
for archive in "${archives[@]}"; do
  tar -tzf "$assets/$archive" >/dev/null
done
./packaging/check-hosting.sh "$assets/$hosting" "$reference"

sources=()
for arch in amd64 arm64; do
  digest=$(< "$digests/image-digest-$arch")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
  sources+=("$image@$digest")
done

verify_index() {
  jq -e --arg revision "$GITHUB_SHA" --arg version "$tag" '
    .annotations["org.opencontainers.image.revision"] == $revision
    and .annotations["org.opencontainers.image.version"] == $version
    and ([.manifests[] | select(.platform.os == "linux") | .platform.architecture] | sort)
      == ["amd64", "arm64"]
    and (.manifests as $manifests | all(
      $manifests[] | select(.platform.os == "linux");
      .digest as $digest | any($manifests[];
        .annotations["vnd.docker.reference.type"] == "attestation-manifest"
        and .annotations["vnd.docker.reference.digest"] == $digest
      )
    ))
  ' "$1" >/dev/null
}

if docker buildx imagetools inspect --raw "$reference" > "$fixup/index" 2> "$fixup/inspect-error"; then
  # A retry reuses the published index for this commit, even if a build ran again.
  if ! verify_index "$fixup/index"; then
    printf 'Registry tag %s has an unexpected revision, platform, or attestation.\n' "$reference" >&2
    exit 1
  fi
else
  if ! grep -Fxq "ERROR: $reference: not found" "$fixup/inspect-error"; then
    cat "$fixup/inspect-error" >&2
    exit 1
  fi
  merge=(docker buildx imagetools create --tag "$reference"
    --annotation "index:org.opencontainers.image.revision=$GITHUB_SHA"
    --annotation "index:org.opencontainers.image.version=$tag")
  "${merge[@]}" --dry-run "${sources[@]}" > "$fixup/index"
  verify_index "$fixup/index"
  "${merge[@]}" "${sources[@]}"
  docker buildx imagetools inspect --raw "$reference" > "$fixup/index"
  verify_index "$fixup/index"
fi

digest=$(docker buildx imagetools inspect --format '{{ .Manifest.Digest }}' "$reference")
[[ $digest =~ ^sha256:[0-9a-f]{64}$ ]]
pinned="$reference@$digest"

# The GitHub release points users at a publicly pullable image. The package
# owner can set public visibility if this is the first release.
mkdir "$fixup/docker"
if ! DOCKER_CONFIG="$fixup/docker" docker pull "$pinned"; then
  printf 'Anonymous pull failed for %s. Check GHCR package visibility.\n' "$pinned" >&2
  exit 1
fi

# Rebuild the same recipe with the verified multi-platform digest.
bundle=$(./packaging/hosting.sh "$tag" "$digest")
./packaging/check-hosting.sh "$bundle" "$pinned"
cp -- "$bundle" "$assets/$hosting"
(
  cd "$assets"
  sha256sum "${archives[@]}" > SHA256SUMS
  sha256sum --check SHA256SUMS
)
uploads=()
for archive in "${archives[@]}" SHA256SUMS; do
  uploads+=("$assets/$archive")
done
# Public demos ship from the same commit as the release notes.
for demo in "site/public/assets/releases/$tag.mp4" "site/public/assets/releases/$tag-"*.mp4; do
  if [[ -f $demo ]]; then
    uploads+=("$demo")
  fi
done

if [[ -z $release ]]; then
  cp "$notes" "$fixup/notes"
  printf '\nContainer image: `%s`\n' "$pinned" >> "$fixup/notes"
  gh release create "$tag" --draft --target "$GITHUB_SHA" --title "$tag" --notes-file "$fixup/notes"
fi
gh release upload "$tag" --clobber "${uploads[@]}"
# Publish only after the workflow attests the final, digest-pinned archives.
printf 'prepared=true\n' >> "$GITHUB_OUTPUT"
