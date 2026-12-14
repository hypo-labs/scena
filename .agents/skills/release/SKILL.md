---
name: release
description: Prepare a Scena release pull request and verify publication.
disable-model-invocation: true
metadata:
  internal: "true"
---

# Release Scena

## 1. Choose the version and branch

Fetch `origin/main` and tags. Start a `release/vX.Y.Z` branch from current
`origin/main`, using a separate worktree if the checkout has local changes.

Use the requested version. If none is given, propose the next version from the
last published GitHub release and the changes since its tag. For the first
release, start with the version already in `Cargo.toml`. Check that the chosen
tag is available.

## 2. Update the version and changelog

Set the package version in `Cargo.toml` when it changes. Build the web assets
and run `cargo check` to update `Cargo.lock`, then inspect the version diff.

Add a new `## vX.Y.Z` heading to the top of `CHANGELOG.md`. Write the notes
from changes since the last release tag, or from the shipped features for the
first release. Describe what users can do and any changes they need for an
upgrade. The heading must match the Cargo package version. The release workflow
uses that section as the GitHub release notes.

## 3. Open the release pull request

Run `git diff --check` and `cargo check --locked` after building the web assets.
Apply `my-voice` to the changelog and PR body. Push the branch and open a PR
to `main` titled `Release vX.Y.Z`. Include the user-facing changes and local
checks in the PR body.

Wait for the Release workflow's metadata check and four native build and
install checks. Share the PR URL and the check results with the maintainer.

## 4. Verify publication after merge

The merge to `main` starts the Release workflow. It publishes the native
archives, Compose bundle, checksums and multi-platform image for the release tag.
Check the workflow run, then use `gh release view vX.Y.Z` to check the release.
Confirm the release includes Linux x86-64, Linux ARM64, macOS Intel, and macOS
Apple silicon archives, `scena-hosting-vX.Y.Z.tar.gz` and `SHA256SUMS`.
Inspect `ghcr.io/hypo-labs/scena:vX.Y.Z` with `docker buildx imagetools inspect`.
Check linux/amd64, linux/arm64, SBOM and provenance. Verify an anonymous
pull before announcing the image. On first publication the package owner
may need to enable public visibility in GitHub Packages.

If an upload fails, rerun the failed workflow jobs from the merge commit. The
workflow resumes the draft and publishes it after all uploads succeed.

If an unpublished version needs a workflow fix, merge the fix and run
`gh workflow run release.yml --ref main -f tag=vX.Y.Z`. The tag must match the
current version on `main`.
