---
name: scena-qa
description: Test local and self-hosted Scena review flows in a real browser. Reproduce UI bugs, verify fixes, and check publishing, login, or access with a generated HTML artifact.
metadata:
  internal: "true"
---

# Scena QA

## Choose a run

Use only Playwright MCP for browser checks. If the tools are unavailable, stop
and tell the user that QA is blocked. If MCP cannot open the review or run a
check, stop the browser run, clean up, and report the error and unverified steps.

Run from the repository root.

| Change | Start here |
| --- | --- |
| File watching, local review, launcher | Follow **Start a local review**. |
| Hosted publishing, preview, or comments | Run `scripts/qa-hosted up private`. |
| Hosted login, organizations, or grants | Run `scripts/qa-hosted up auth`. |
| Deployment image, volumes, or setup wizard | Follow [Test the Compose wizard](../../../docs/misc/howto-develop-and-test.md#test-the-compose-wizard). |

## Record video evidence

For a requested feature or bug fix with visible behavior, or when the user asks
for a recording, follow the [Scena video skill](../scena-video/SKILL.md). Capture
and verify the relevant device profiles during the QA run. Save the recordings
before closing the browser contexts or resetting the run. Include links to the
edited clips and the results in the QA report.

## Start a local review

Build the web assets and the local binary once, then rebuild after changes to
either part. Use the checkout's binary for the test.

```sh
npm --prefix web ci
npm --prefix web run build
cargo build --locked --target-dir target

mkdir -p .qa
qa_run=$(mktemp -d "$PWD/.qa/run.XXXXXXXX")
mkdir -m 700 "$qa_run/profile"
mkdir "$qa_run/artifacts" "$qa_run/evidence"
export SCENA_PROFILE="$qa_run/profile"
export SCENA_CONFIG="$qa_run/config.toml"
export PATH="$PWD/target/debug:$PATH"
```

Tool calls can start fresh shells. Keep the absolute run path and pass the same `SCENA_PROFILE` and
`SCENA_CONFIG` on every Scena command. Parallel runs need separate profiles,
configuration files and artifact copies. If you rebuild, stop the old owner with that run's profile
before reopening, so the test uses the new binary.

Generate a standalone HTML artifact using [the Scena skill](../scena/SKILL.md)
and put it in `artifacts/`. Pick content and interactions that exercise the
requested flow. For a quick baseline, copy `tests/fixtures/proposal.html`.

```sh
cp tests/fixtures/proposal.html "$qa_run/artifacts/proposal.html"
SCENA_PROFILE="$qa_run/profile" SCENA_CONFIG="$qa_run/config.toml" \
  ./target/debug/scena open "$qa_run/artifacts/proposal.html" --local --no-browser
```

## Start a hosted instance

The script builds the checkout and prints the run ID, directory, and endpoints.
Use the printed directory as `qa_run` and set `SCENA_PROFILE="$qa_run/profile"`
and `SCENA_CONFIG="$qa_run/config.toml"` for every CLI call. Use separate browser contexts for each run.

- **Private.** Open the printed review URL in a new Playwright context. Wait for
  **Ready**, post a comment, and reload. Verify that the comment still appears.
  To use another artifact, set `app` to the printed app URL and run
  `target/debug/scena --remote "$app" publish "$artifact"`.
- **Authenticated.** Open the printed app URL. Follow
  [Hosted login QA](../../../docs/misc/howto-develop-and-test.md#hosted-login-qa) to set up
  certificate trust, enter the bootstrap code, sign in as the owner and publish
  the first review. Verify the requester cannot sign in without an invitation
  in a second Playwright context. Create a sign-in invitation in Administration,
  accept it as the requester, then open the private review in that context.
  Request access, grant it as the owner, and verify the requester can open the
  preview. Revoke the grant and verify the requester loses access in the open tab.

If the default Playwright context rejects the fixture CA, create a disposable
context for each account with Playwright MCP `browser_run_code_unsafe`. Use
`page.context().browser().newContext({ ignoreHTTPSErrors: true })` only for
this loopback fixture. Keep the page in that context for subsequent checks and
close the context when done. The CLI still uses the fixture CA.

Use `scripts/qa-hosted status "$run_id"` for endpoint checks and
`scripts/qa-hosted logs "$run_id"` for diagnosis. Keep test passwords, bootstrap
codes, and session data out of evidence.

## Test in the browser

For a local review, follow [Open the served review in a browser tool](../scena/references/browser-preview.md).
For a hosted review, use the URL from the publish result.
For a standard Playwright context, use `browser_tabs` with `action: "new"`
and a unique `isolatedContext` for this run.
Wait for the preview status to show **Ready** before interacting.

Use page snapshots to find controls and click, type, or select text as a
reviewer would. Check the visible result after each step. Use the review shell
to post and reveal comments.
For live revision checks, save an edit to the source HTML and watch the UI
update. For a first-use or persistence check, distinguish a fresh browser
context from reopening in the same context.

## Investigate and rerun

Record the artifact path, review or thread ID, steps, expected and actual result,
and browser or viewport details relevant to the case in `evidence/`. Save a
screenshot, console errors, or failed requests when they help explain the result.
Keep the launcher and any owner credentials out of reports.

For a requested fix, reproduce the failure, inspect the evidence, make the edit,
and replay the same steps. Use a fresh profile and browser context when the
result depends on first-use state. Report which flows passed and which remain open.

## Finish or reset

Close the run's browser tabs. For a hosted run, use
`scripts/qa-hosted down "$run_id"` to retain the database and evidence.
Use `scripts/qa-hosted reset "$run_id"` when you want to discard that run.

For a local review, stop its owner with
`SCENA_PROFILE="$qa_run/profile" "$PWD/target/debug/scena" stop`. Stop keeps the
database and launchers for investigation. Keep the run if someone needs that
evidence. To discard it, remove only that run's directory under `.qa/` after its
owner has stopped. Start another run for a clean profile and browser context.
