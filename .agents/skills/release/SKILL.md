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

`CHANGELOG.md` is the source for both the public site at `/changelog/` and the
GitHub release notes. Review all changes since the last published release tag,
including any `Unreleased` entries. Move the changes that ship into a new
`## vX.Y.Z` section. Keep any remaining work under `## Unreleased` and make
its availability clear. Remove the `Unreleased` section when it is empty.
The newest version heading must match `Cargo.toml`.

Write the notes for artifact authors, reviewers, and self-hosters. Lead with
what changes in their workflow or which problem the release fixes. Combine
related changes into one entry. Use the names people see in the UI and link
to guides when they can help readers try a feature. Include CLI and skill
update instructions when relevant. Give self-hosters a separate upgrade
paragraph with the image tag, backup requirements, and any configuration or
migration steps. Leave internal implementation details in the commit history
unless they affect these workflows. Check claims against the changes that
actually ship in the release.

### Record changes to the canvas and artifact experience

When a release changes how people use canvases or artifacts, record a demo
video for the changelog. Include new features, UI changes, small refinements,
and visible bug fixes. Review the release notes and commits to identify every
affected workflow.

Use the [Scena QA skill](../scena-qa/SKILL.md) to run the release candidate in a
real browser with disposable data. Record the actual interactions and their
results. Include a short segment for each change, with English captions that
explain the action. Use realistic artifacts and keep credentials and personal
data out of the recording.

Record with Playwright MCP's `browser_run_code_unsafe`. Create a disposable
browser context with `recordVideo` and a fixed viewport. Perform the actions
in the actual Scena page, wait briefly for each result, then close the context
and save the page video. Keep the raw clips under the QA run directory. Use
FFmpeg to trim, combine and caption them.

Export an H.264 MP4 with browser-compatible yuv420p pixel format and fast-start
metadata. Export a VP9 WebM too, for browsers without H.264 support. Save them
under `site/public/assets/releases/vX.Y.Z.mp4` and `vX.Y.Z.webm`. Keep each
video below the site's static asset size limit (25 MiB). If needed, split it
into named clips. Embed the video under its version heading in
`CHANGELOG.md` using a responsive `<video controls playsinline preload="none">`
element. List the WebM source first and the MP4 source second, using
root-relative asset URLs. Add a poster and link to the public MP4 for GitHub
release readers. Include English captions in the video or a WebVTT caption
track.

Check each segment against the release notes, then verify playback and seeking
on the built changelog at desktop and mobile widths. Releases with no changes
to the canvas or artifact experience can ship without a video.

## 3. Open the release pull request

Apply `my-voice` to the changelog and PR body. Run `git diff --check` and
`cargo check --locked` after building the web assets. Build and test the public
site with `npm --prefix site test` and check that
`site/dist/changelog/index.html` shows the new version and its notes.
Push the branch and open a PR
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

After publication, check [the public changelog](https://scena.marcos.id/changelog/)
for the new release heading and notes. Verify the Cloudflare production build
for the release commit using the [site guide](../../../docs/misc/howto-site.md).
When the release includes a demo, play it from the production changelog and
verify that each clip loads.
If the site is stale, diagnose the deployment and follow the guide to publish
it from current `main`.

If an upload fails, rerun the failed workflow jobs from the merge commit. The
workflow resumes the draft and publishes it after all uploads succeed.

If an unpublished version needs a workflow fix, merge the fix and run
`gh workflow run release.yml --ref main -f tag=vX.Y.Z`. The tag must match the
current version on `main`.
