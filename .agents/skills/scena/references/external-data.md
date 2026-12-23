# Fetch optional live data

When the user asks for live data from an external API, use plain browser
JavaScript and one `<meta name="scena:connect" content="https://api.example.com">`
per exact HTTPS origin in the artifact head. Keep CSS, scripts, and media
embedded. Add loading, failure, and offline states. Use `fetch()` with
`credentials: 'omit'` against an API that allows CORS from an opaque origin
(`Origin: null`). Keep secrets out of the HTML.

Run `scena inspect <path> --agent` to read `connect_requested` and save the
`revision` digest before asking for approval.
If the list is empty, follow the ordinary opening flow. Otherwise tell the
author which destinations the artifact requests. Explain that the artifact
can send data from the reader's browser to those origins. Ask which origins
to allow if the author has not approved them for this revision. Use only the origins the author approved, one
`--allow-connect <origin>` flag per origin on `scena open`, `scena start`, or
`scena publish`. Always pass `--expect-revision <digest>` with the digest
from discovery when granting access. If the command reports a changed
revision, run discovery again and ask for new approval. The noninteractive
commands return `connect_requested` and `connect_allowed` in their JSON
review details when declarations exist.
Without flags a new review opens offline.

Example after the author approves Open-Meteo for the revision saved in
`DIGEST`.

```sh
scena open weather.html --local --agent \
  --expect-revision "$DIGEST" --allow-connect https://api.open-meteo.com
scena publish weather.html --agent --remote https://scena.example.org \
  --expect-revision "$DIGEST" --allow-connect https://api.open-meteo.com
```

The reader opens **Connections Off** beside the review controls to see the
approved destinations. Select **Allow** to enable requests for this visit or
**Keep off** to use the offline fallback. Changing access reloads the preview
and may discard unsaved artifact state. In local, private-network, and signed-in
reviews, the reader can opt in to **Remember for this version in this browser**.
Select **Turn off** under **Connections On** to clear that choice and reload
offline. Canvas previews, thumbnails, and anonymous public publications stay
offline. Verify the fallback and the online interaction from a standalone
review when a browser tool is available.

The author's approval covers the current revision. Reopen an edited local
artifact with `scena open --review <review-id> --local --expect-revision <digest>
--allow-connect <origin>` after discovery and approval of that revision.
Revoke local approval with `scena open --review <review-id> --local --deny-connect`. For hosted reviews,
publish with `--review <review-id>` and omit any origins you wish to revoke.
See the [API example](https://scena.hypolabs.co/docs/artifacts/#fetch-live-data-from-an-api).
