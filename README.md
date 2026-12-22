# PR 85 browser QA

Product SHA `8e8bdf5e84c4f2396c5b9fbfe04f34099a98d8e2`. PR head `88ecb913a8aad301e581160ef783c24d8d1a5e72` adds a test synchronization fix only. Baseline `53e7d623c30d997023201214ea13d81eaddfef31`.

All eight browser checks passed in an isolated local profile using Headless Chromium 160 on Linux. The desktop recording shows the baseline error and five successful mouse selections across the original document and interactive starters, table cell, active simulator step, and minimal CSS variable reproduction. Each successful case shows the exact quote, draft outline, comment posting, and the reopened thread after reload. The saved quote and comment remain available with Location unconfirmed.

## Recordings

- [Desktop before and after](video/desktop-before-after.mp4) — 1440 × 900 capture, native mouse drag.
- [Android tablet](video/android-tablet.mp4) — 800 × 1280 emulated viewport.
- [iPad](video/ipad.mp4) — 1024 × 1366 emulated viewport.
- [iPhone](video/iphone.mp4) — 390 × 844 emulated viewport.

The Chromium touch emulator did not create a native selection after a long press. The mobile cases prepare the DOM range and use real touch taps for the comment controls, posting, and reopening. The recording captions identify this limitation. Physical devices, native OS selection handles, WebKit and hosted reviews remain unverified.

[Browser results](results.json) · [Video checksums](video/sha256.txt)

All four MP4 files decoded without errors and passed seeking checks. The exports use H.264 and yuv420p at 25 fps.
