---
name: scena-video
description: Record and edit Scena videos for feature demos, bug fixes, QA evidence, changelog entries, and releases. Use when a Scena change needs a video or when the QA or release skill requests one.
metadata:
  internal: "true"
---

# Scena video

## 1. Plan the recording

Identify the user-facing change, the steps that demonstrate it, and the visible
result. For a bug fix, capture the reproduction before the fix when possible,
then replay the same steps with the fix. For a release, map each visible change
in the release notes to a segment. Group related changes into one workflow.
Use realistic proposals, prototypes, dashboards, or canvases with disposable data.

For browser demos, use the [Scena QA skill](../scena-qa/SKILL.md) to start the
checkout under test and prepare isolated profiles and browser contexts. Reuse
an active QA run when available. When QA invokes this skill, continue that run
without restarting its setup or recording a second time. Record the commit,
profile, artifact, steps,
expected and actual results, and browser/device for each clip in `evidence/`.

## 2. Capture the real interaction

Use these viewport profiles as the default matrix for responsive UI changes.
Dimensions are CSS pixels. Use touch and mobile emulation for mobile profiles,
and verify the controls work with touch input. Run both orientations when the
layout or workflow depends on rotation.

| Profile | Viewport | Input |
| --- | --- | --- |
| Desktop | 1440 × 900 | Mouse and keyboard |
| Android tablet | 800 × 1280 | Touch |
| iPad | 1024 × 1366 | Touch |
| iPhone | 390 × 844 | Touch |

Exercise the changed workflow on each applicable profile. For a responsive
change, record all four. For a device-specific fix, record the affected profile
and any other profile needed to demonstrate the result. Label simulated devices
as emulated viewports in the QA report. Record real devices when available and
requested. Report any profile you could not verify.

Use Playwright MCP `browser_run_code_unsafe` with a disposable browser context,
`recordVideo` and a fixed viewport. Set the video size explicitly to preserve
the viewport aspect ratio. Perform the actual actions, check each result, and
pause long enough for the viewer to read it. Record touch interactions with
appropriate touch actions. Keep the pointer or touch indication visible where
it helps follow the action. Close the context to finalize the video before
saving it to the QA run's `evidence/video/raw/` directory. Confirm that the files
are accessible to local editing tools. Start a new recording for each profile
or independent workflow so the clips can be replayed and edited separately.

Keep credentials, personal data, launcher URLs, and session tokens out of all
recordings. For authenticated workflows, begin recording with sanitized test
accounts and an established session. Preserve raw evidence and label any failed
check accurately, even when the result is unsuitable for a release demo.

## 3. Edit and export

Follow the [video design and export reference](references/design-and-export.md)
for titles, captions, framing, posters, and encoding. Use the same design for
QA summaries and public demos. A raw bug reproduction may be shared directly
when uninterrupted evidence is needed.

For QA, put edited MP4 clips and their raw sources under the run's
`evidence/video/` directory. Return links to the clips alongside the test results.
For a release, prepare the public MP4, WebM, and poster for each demo, and embed
those files in the changelog as described in the reference.

## 4. Review the finished video

Play each exported clip from start to finish. Check the actual actions and
results against the planned coverage, including each recorded viewport. Verify
that text is readable at the intended playback size, captions stay clear of
controls, and portrait footage retains its proportions. Check duration, codec,
pixel format, dimensions, and file size with FFprobe. Confirm playback and seeking.
For public clips, also verify the built changelog at desktop and mobile widths.

Finish when every planned segment has a playable file or a documented reason
for missing coverage. Report the file paths, covered workflows, viewport sizes,
and QA results to the caller. The release skill owns publication.
