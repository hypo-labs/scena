# Video design and export

Use the [Scena brandbook](../../../../docs/brand/readme.md) as the source for
artwork, colors, typography, and clear space. Read it before creating graphics.
Use the bundled Instrument Sans font from
`site/public/assets/instrument-sans.woff2` and the approved signature or symbol
from `docs/brand/assets/`. Keep the application and artifact colors as captured.

## Titles, captions, and posters

Use a consistent composition for each clip. The default is Cream (#F7EFE2)
with Espresso (#593628) text. Use Roast (#211711) with Cream text for a dark
composition. Use the corresponding approved logo artwork in either case.

- Open a public demo with a short title card using the Scena signature, the
  feature or workflow name, and the version if known. Hold for 2–3 seconds.
- Use Instrument Sans Semibold for titles and Medium for labels. Start with
  64 px titles and 32 px captions on a 1920 × 1080 frame. Scale the typography
  with the output resolution. Use at most two caption lines at a time.
- Use a solid brand-colored caption area below or beside the capture, with
  generous padding. Reserve at least 5% of the frame for outside margins.
  Keep the full app viewport visible, including toolbars and open panels.
- Label device transitions with the profile name. Keep text focused on the
  action and its result, for example, “Open Insert to add a diagram on iPhone.”
  Use US English for public videos and apply `my-voice` to public copy.
- Keep motion simple. Use short cuts between workflows. Leave the visible
  result on screen for at least two seconds. Trim idle loading time when it
  has no bearing on the behavior being demonstrated. Keep meaningful waits
  and errors in QA evidence.
- Use a title card or a representative frame with readable text as the poster.
  Apply the same color, type, and logo rules. Use the approved artwork at its
  original aspect ratio and respect the brandbook's clear space.

Use the [title card template](../assets/title-card.html) for covers, chapter
cards, and posters. Serve the repository root on a temporary local HTTP server
so the template can load the original logo and font. Open the template at the
output dimensions and pass URL-encoded `title`, `label`, `subtitle`, and
`theme` (light or dark) parameters. For example, use
`?title=Arrange%20frames%20into%20slides&label=Scena%20vX.Y.Z%20%C2%B7%20iPad`.
Wait for fonts and artwork to load, then capture the card as an image with
Playwright MCP. Check text fit before using the image in the edit. Use the same
font and colors for captions placed around the footage. Keep the clip
understandable with audio muted.

## Composition and encoding

Compose landscape demos at 1920 × 1080 by default. Preserve the recorded
aspect ratio when fitting clips to the output. For phone and portrait tablet
flows, prefer a separate portrait clip or a portrait capture beside a caption
column. Use 1080 × 1920 for phone-first clips. Choose separate clips whenever
fitting the whole viewport into a landscape frame makes the UI text too small.

Keep editable graphics, an edit script or command log, and intermediate files
under the QA run. Use FFmpeg to trim and combine clips, render graphics and
captions, and encode the composed master. Use these commands as a starting
point for a composed master with even dimensions and no required audio track.

```sh
ffmpeg -i master.mkv -c:v libx264 -pix_fmt yuv420p -crf 20 -preset slow \
  -movflags +faststart -an demo.mp4
ffmpeg -i master.mkv -c:v libvpx-vp9 -pix_fmt yuv420p -crf 30 -b:v 0 \
  -an demo.webm
ffmpeg -ss 1 -i demo.mp4 -frames:v 1 demo.webp
ffprobe -v error -show_streams -show_format demo.mp4
```

Choose the poster timestamp to show the intended title or result. If narration
is part of the requested video, preserve it with AAC in MP4 and Opus in WebM
and provide captions. Check the exported media and adjust encoding quality as
needed. Aim for short, focused clips that keep app text sharp.

## Changelog and release files

Use the version tag as the filename stem. For several demos, append a workflow
or device slug, such as `vX.Y.Z-canvas-iphone`. Store matching MP4, WebM, and
WebP poster files under `site/public/assets/releases/`. Keep every file below
25 MiB for the site's static asset limit. Split longer demos if necessary.

Embed each demo under its version heading in `CHANGELOG.md`. Use a descriptive
accessible label and a direct link for GitHub release readers.

```html
<video controls playsinline preload="none" poster="/assets/releases/vX.Y.Z.webp" aria-label="Scena vX.Y.Z feature demos">
  <source src="/assets/releases/vX.Y.Z.webm" type="video/webm">
  <source src="/assets/releases/vX.Y.Z.mp4" type="video/mp4">
</video>
```

```md
[Watch the vX.Y.Z feature demos](https://scena.hypolabs.co/assets/releases/vX.Y.Z.mp4).
```

Use English on-screen captions or a WebVTT track. Include the caption file
alongside the media when using a track. Run the public site checks in the
[site guide](../../../../docs/misc/howto-site.md) and verify each new clip plays
and seeks at desktop and phone widths. The release workflow attaches the
version's MP4 demos to its GitHub release.
