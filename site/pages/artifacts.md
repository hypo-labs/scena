# Artifacts

An artifact is the HTML your reader opens to read a proposal, explore a diagram, or try a prototype. Scena can open a file you already have or one your agent creates for the review.

## Choose a starting point

- Use the **document** starter for an RFC, incident write-up, or decision brief. It includes a readable text column and print styles.
- Use the **interactive** starter for a simulation, walkthrough, or clickable prototype. It includes local controls and a script that connects them to visible results.
- Start from an existing HTML file when it already fits the reader's task.

For a skill installed with `install.sh --with-skill`, copy a starter into the project before editing it.

```sh
cp "$HOME/.agents/skills/scena/assets/document/index.html" ./proposal.html
scena open ./proposal.html
```

For the interactive starter, change `document` in the source path to `interactive`. You can also ask your [agent](/docs/agents/) to copy the starter into a path you choose.

## Give important targets stable IDs

Readers can comment on ordinary elements or select text. An authored anchor helps Scena find an important target again after an edit.

```html
<h2 id="rollback-plan" data-scena-anchor>Rollback plan</h2>
```

Use a unique ID within the artifact. Keep it when the same target moves or its wording changes. Give a replacement target a new ID.

## Fetch live data from an API

An artifact can show live data from an external HTTPS API, such as a weather
forecast. Scena opens reviews offline by default. Declare each API origin in
the HTML head and use the browser's regular `fetch()` API.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="scena:connect" content="https://api.open-meteo.com">
  <title>São Paulo temperature</title>
</head>
<body>
  <p id="temperature" role="status">Live temperature unavailable.</p>
  <button id="refresh">Fetch temperature</button>
  <script>
    document.getElementById('refresh').onclick = async () => {
      const status = document.getElementById('temperature');
      status.textContent = 'Loading temperature…';
      try {
        const response = await fetch(
          'https://api.open-meteo.com/v1/forecast?latitude=-23.55&longitude=-46.63&current=temperature_2m',
          { credentials: 'omit' }
        );
        if (!response.ok) throw Error('API unavailable');
        const data = await response.json();
        status.textContent = data.current.temperature_2m + ' °C';
      } catch {
        status.textContent = 'Live temperature unavailable. Try again later.';
      }
    };
  </script>
</body>
</html>
```

Save the example as `weather.html`. Discover the requested destinations before
opening it. Save the returned `revision` digest as `DIGEST`, then approve
the HTTPS origin if you trust the artifact.

```sh
scena connect weather.html --json
# Set DIGEST to the revision from the JSON result.
scena open weather.html --expect-revision "$DIGEST" \
  --allow-connect https://api.open-meteo.com
```

If the file changes before approval, Scena rejects the command. Inspect
the new revision before approving it.

Agents can use the same discovery with `scena start` and request the author's
approval in chat. The headless command returns the review details without
prompting.

```sh
scena start weather.html --local --headless --no-browser --json \
  --expect-revision "$DIGEST" --allow-connect https://api.open-meteo.com
```

For a hosted instance, use the same flags on publish.

```sh
scena publish weather.html --remote https://scena.example.org \
  --expect-revision "$DIGEST" --allow-connect https://api.open-meteo.com
```

Repeat both the meta tag and the flag for additional origins. Use exact HTTPS
origins, including a non-default port when required, with no paths, credentials,
query strings, fragments, or wildcards. An artifact may declare up to 16
origins. Approve only the ones it needs.

When a standalone review has approved destinations, **Connections Off** appears
beside the review controls. Open it to see the exact origins and select **Allow**
to enable requests for this visit. Select **Keep off** to continue browsing
with the offline fallback. Trust the artifact before you allow requests.
Changing access reloads the preview, so save any work in the artifact first.

For local, private-network, and signed-in reviews, check **Remember for this
version in this browser** to reuse your choice on the next visit. This setting
applies to the current review and approval, and to your account when signed in.
On an invite link, access lasts for the current visit. Open **Connections On**
and choose **Turn off** to reload offline and clear any remembered choice.
Canvas previews, thumbnails, and anonymous public publications stay offline.

The author's approval applies to the current artifact revision. A file edit
or new published revision needs new approval, even if the origins stay the
same. After discovery and approval of the new revision, reopen locally with
`scena open --review REVIEW_ID --expect-revision DIGEST --allow-connect
https://api.open-meteo.com`. Revoke local approval with `scena open --review
REVIEW_ID --deny-connect`. For hosted reviews, publish the same HTML with
`--review REVIEW_ID` and omit `--allow-connect`. Revocation blocks future
online preview loads. A preview that has already loaded can keep making
requests until its iframe reloads or closes.

Requests run in the reader's browser. An enabled artifact can send data to an
approved origin, which also sees the reader's IP address. The API must allow
browser cross-origin requests from an opaque sandbox origin (`Origin: null`).
Public APIs that allow CORS with `Access-Control-Allow-Origin: *` work for
requests without credentials. Keep API keys and other secrets out of the HTML.
Use a loading state and a useful offline fallback. External scripts, styles,
images, and frames remain blocked.

## Send a form response

Use a button to pass field values to Scena. The review shell shows the
destination and answers for confirmation. The same file still works offline.

```html
<label for="priority">Rollout priority</label>
<input id="priority" value="Recovery">
<button id="send" type="button">Review response</button>
<p id="status" role="status"></p>
<pre id="copy" hidden></pre>
<script>
  const send = document.querySelector('#send')
  const copy = document.querySelector('#copy')
  const status = document.querySelector('#status')
  send.addEventListener('click', async () => {
    if (send.getAttribute('aria-disabled') === 'true') return
    const priority = document.querySelector('#priority').value
    send.setAttribute('aria-disabled', 'true')
    copy.hidden = true
    status.textContent = ''
    try {
      const result = await window.scena?.submit?.({
        formId: 'rollout',
        values: { priority }
      })
      if (result?.status === 'queued') {
        status.textContent = 'Response saved.'
      } else if (result?.status === 'cancelled') {
        status.textContent = 'You can edit your answer.'
      } else {
        status.textContent = result?.status === 'unknown'
          ? 'Check the queue before sending again.'
          : 'Copy your answer below.'
        copy.textContent = 'Rollout priority: ' + priority
        copy.hidden = false
      }
    } finally {
      send.removeAttribute('aria-disabled')
    }
  })
</script>
```

Use Scena v0.11.0 or later for the local workflow. See the
[submission guide](/docs/delivery/#receive-form-submissions-from-a-local-review)
for other destinations, field limits, and queue commands.

## Check the result

[Compare phone and desktop widths on a canvas](/docs/canvas/). Try the main interaction with the keyboard and check that each control gives visible feedback. Then [test a copy offline](/docs/portability/) before you send it.
