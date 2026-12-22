# PR 85 — Text attachment recovery browser QA

Tested product commit `f2df279bc876a2b8f98c6c46db8f1cd5f56849f1`. Baseline capture fix `8e8bdf5e84c4f2396c5b9fbfe04f34099a98d8e2`.

All 12 browser cases and four live revision stages passed in isolated local profiles. Every measured draft, attachment and reveal outline matched the actual DOM Range rectangle with zero CSS-pixel difference. The cases cover both original starters, the minimal CSS variable reproduction, stored legacy comments, the interactive runtime reset, and nested scrolling. Geometry measurement left the scroll positions unchanged at 0/0. Opening the thread explicitly scrolled to 206/396 and revealed the correct range.

The live source revision test moved a section and its confirmed attachment followed. When two sections contained the same quote and context, or when the quote was removed, Scena kept the comment, removed the pin and outline, and showed the replacement instruction.

## Recordings

- [Desktop before and after](video/desktop-anchor-recovery.mp4) — 1440 × 900 native mouse selection, post, reload, reopen, and Show on artifact.
- [Live revision recovery and warning](video/desktop-revision-recovery.mp4) — moving the selected text, creating an ambiguous duplicate, and removing the quote.
- [Desktop regression coverage](video/desktop-regression-coverage.mp4) — both starters, table cell, simulator step, legacy stored comments, CSS variable fixture, and nested scrolling.
- [Android tablet](video/android-tablet.mp4) — 800 × 1280 emulated touch viewport.
- [iPad](video/ipad.mp4) — 1024 × 1366 emulated touch viewport.
- [iPhone](video/iphone-final.mp4) — 390 × 844 emulated touch viewport.

Chromium's mobile emulation did not create a native selection on long press. The touch videos show DOM range setup followed by actual touch taps. Native mobile selection, physical devices, WebKit and hosted reviews remain unverified.

The QA harness recovered from an MCP transport interruption, a VM file-edit limitation, and two control/selector timing assumptions. The final repeated checks passed. Raw intermediate recordings remain in the local QA run. Every MP4 passed full decode, seeking and visual checks.

[Structured browser results](results.json) · [SHA-256 checksums](video/sha256.txt)
