# Brand a Scena instance

A studio can use its name, mark, and action colors in the review interface.
Scena reads these settings when the local owner or hosted server starts.
The HTML previews and saved canvas drawings keep their authored colors.

## Create a brand file

Save this as `brand.json`.

```json
{
  "version": 1,
  "default": {
    "name": "North Studio",
    "light": { "action": "#164778", "onAction": "#ffffff" },
    "dark": { "action": "#a4d6ff", "onAction": "#102135" }
  }
}
```

Add `"mark": "logo.png"` inside `default` to use a logo. The path can be
absolute or relative to the JSON file's directory. Scena accepts PNG files
up to 1 MiB and 512 × 512 pixels, decodes their pixels, and serves a new PNG
without the original metadata. Without a mark, the interface uses a monogram.

Use six-digit hexadecimal sRGB colors in both modes. The action text needs
at least 4.5:1 contrast with its background. The action background needs
at least 3:1 contrast with the adjacent shell surfaces. Scena derives the
hover, pressed, and action-text colors from the pair.

The JSON file can contain up to 16 KiB. Names can contain 1–80 characters,
including spaces and punctuation, and must contain a non-whitespace character. Run the
same validation the server uses before restarting it.

```sh
scena brand check ./brand.json
```

## Preview a local review and canvas

Run these commands from the repository root with the [checkout binary built](howto-develop-and-test.md#browser-smoke-test).
Use a fresh profile so another running owner cannot supply its settings.
The example uses `jq`.

```sh
export PATH="$PWD/target/debug:$PATH"
export SCENA_BRAND_FILE="$PWD/brand.json"
export SCENA_PROFILE="$(mktemp -d)"
unset SCENA_REMOTE SCENA_BOARD_LINK
scena brand check "$SCENA_BRAND_FILE"
scena open tests/fixtures/proposal.html --no-browser
board=$(scena board create 'Brand preview' | jq -r .id)
scena board add "$board" tests/fixtures/proposal.html --x 0 --y 0
scena board add "$board" tests/fixtures/proposal.html --x 800 --y 0 --width 375
scena board open "$board" --no-browser
```

Open the private launcher links printed by the commands. Use the review's
**Preview options** and the canvas's **Color theme** menu to try Light,
Dark, and Automatic. Inspect the canvas controls and compare the two cards.
The preview contents should have the same colors in both modes.

Use a narrow browser window to check the mark and controls at phone widths.
Then open the catalog to check the navigation identity.

## Set a hosted instance brand

Mount `brand.json` and the optional mark read-only into the server container.
Set `SCENA_BRAND_FILE` to the absolute path inside the container. For example,
add these settings to the Scena service in your Compose configuration.

```yaml
environment:
  SCENA_BRAND_FILE: /brand/brand.json
volumes:
  - ./brand:/brand:ro
```

Keep the existing service environment and storage mounts. Validate the mounted file in a container using the same image before restarting
Scena.

```sh
docker compose run --rm --no-deps --entrypoint scena scena brand check /brand/brand.json
docker compose up -d scena
```

On authenticated hosting, check the sign-in page in both color modes.
The OIDC provider keeps its own name and sign-in page.

## Brand an organization

On an authenticated server, a studio can give each client its own brand.
Use a signed-in CLI session to find the organization's stable ID.

```sh
scena org list
```

Add an `organizations` object alongside `default`. Replace the example UUID
with the organization's ID from the command output.

```json
{
  "version": 1,
  "default": {
    "name": "North Studio",
    "light": { "action": "#164778", "onAction": "#ffffff" },
    "dark": { "action": "#a4d6ff", "onAction": "#102135" }
  },
  "organizations": {
    "4f8b362d-89a1-4bf7-b14e-bba91f4b3dcd": {
      "name": "Cedar Studio",
      "light": { "action": "#245c35", "onAction": "#ffffff" },
      "dark": { "action": "#a4e5b5", "onAction": "#102135" }
    }
  }
}
```

Each organization entry defines its own name, optional PNG mark, and both
color pairs. The same validation and file limits apply. A missing entry uses
`default`. Sign-in, the catalog, access requests, anonymous publications,
and private or local sharing also use the instance brand.

The organization that owns a review determines its brand, even when a
reviewer from another organization receives a direct grant. When the same
review appears on a canvas, the canvas's organization determines the outer
interface colors and identity throughout editing and presentation.

Validate the complete file with `scena brand check` and restart the server.
Open a review and a canvas from each organization with an authorized account.
Then try a direct grant to an account from another organization. Compare the
name, favicon, and action colors in both modes. Revoke the grant and check the
access screen, then sign out and check the sign-in page.

Scena keeps the validated configuration in memory. Changes take effect on
the next server start, and an invalid file prevents startup. The configuration
requires no database migration or web rebuild.

## Restore the default appearance

For a local preview, stop the owner before unsetting the variable.

```sh
scena stop
unset SCENA_BRAND_FILE
scena open tests/fixtures/proposal.html --no-browser
```

Open the new launcher and compare the original Scena palette. For a hosted
instance, remove the environment variable and restart the service. On a
rollback, keep the server and web bundle from the same build.
