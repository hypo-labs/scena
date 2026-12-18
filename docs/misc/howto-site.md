# Develop and publish the Scena site

The public site runs on Cloudflare at [scena.marcos.id](https://scena.marcos.id/). Astro builds the home page, examples, and docs into `site/dist/`. The Scena review app in `web/` has its own build.

## Run it locally

Use Node.js 24 and npm to match CI. Run these commands from the repository root.

```sh
npm --prefix site ci
npm --prefix site run dev
```

Open [the local home page](http://localhost:4184/) or [the local docs](http://localhost:4184/docs/). Set `PORT` to use another port. Stop the dev server before running a production preview on the same port.

```sh
npm --prefix site run dev -- stop
```

## Edit content

| Content | Source |
| --- | --- |
| Home | `site/src/pages/index.astro` and `site/src/components/` |
| Demo, gallery, and downloads | Shared markup in `site/src/samples/` and copy in `site/content.ts` |
| [Interactive hosting guide](https://scena.marcos.id/examples/self-hosting/) | `site/src/samples/self-hosting.html`, `site/examples/self-hosting.*` and `site/self-hosting.ts` |
| Guides and navigation | `site/pages/` and the ordered groups in `site/guides.ts` |
| Imported guides | Files under `docs/` and `CHANGELOG.md`, listed in the `imported` map in `site/guides.ts` |
| Fonts and artwork | `site/public/assets/`, including font licenses |

After changing the logo or hero ribbons, run `npm --prefix site run build`, then `(cd site && node render-social.ts)`. Check the 1200 × 630 preview in `site/public/assets/scena.png` and commit it. Bump the image URL version in `Page.astro` so link previews pick up the new artwork.

The hosting guide shares its markup, styles and script with the downloadable
HTML file. The portable version embeds the illustration, fonts and licenses.
After editing it, test the switches and deployment choices offline. Run
`scena open site/dist/examples/self-hosting/artifact.html` to check the review.

Keep guide headings unique within each page. Test all three artifacts after changing shared markup. Use the `tw:` prefix for Tailwind utilities. Keep typography, responsive layout rules, and motion in the page stylesheets.

## Replace the homepage film

Keep the master at `site/public/assets/scena-film.mp4`. The player uses native HLS where available and falls back to the MP4. The build splits the file at keyframes and writes a versioned playlist. The Worker streams those same parts for MP4 requests. Deploy the Worker and the assets together.

Use H.264 video with four-second closed GOPs and AAC audio. For a 60 fps source with matching audio and video lengths, run this from the repository root.

```sh
ffmpeg -i master.mov -c:v libx264 -pix_fmt yuv420p -crf 16 -g 240 -sc_threshold 0 \
  -c:a aac -ar 48000 -b:a 192k \
  -movflags +frag_keyframe+delay_moov+default_base_moof+global_sidx \
  site/public/assets/scena-film.mp4
```

Update the poster and English captions with the film. If the runtime changes, update the duration in `Hero.astro` and `Canvas.astro`. Test playback and seeking with the built site.

## Add a release demo

For releases that change how people use canvases or artifacts, follow the
[release skill](../../.agents/skills/release/SKILL.md) to record the real UI.
Save the captioned MP4, WebM and poster in `site/public/assets/releases/` using
the release tag in their filenames. Keep each video below 25 MiB for Cloudflare's
static asset limit. Embed it under that version in `CHANGELOG.md` and add a
direct link to the public video. The site tests check playback and seeking.

## Verify a build

```sh
npm --prefix site exec -- playwright install chromium
npm --prefix site test
npm --prefix site run preview
```

The test suite builds the site, checks links and browser flows, then runs `wrangler deploy --dry-run`. Set `CHROMIUM_PATH` to use an existing Chromium executable. The preview serves the built files on loopback. Set `HOST` to the machine's Tailscale IP to share them with devices that can reach that address and port.

For a local check of Cloudflare routing, run `npx wrangler dev --local` from `site/` and open the URL Wrangler prints. Check the home page, a direct docs link, search, the 404 page, and a download. Cloudflare may redirect `artifact.html` to an extensionless URL. The browser should still save an HTML file that opens offline.

## Automatic deployments

[Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/) must have access to `hypo-labs/scena`. A matching push to `main` publishes production. A matching push to another branch publishes a branch preview. GitHub Actions runs the Site tests separately.

The worker configuration lives in [`site/wrangler.jsonc`](../../site/wrangler.jsonc). Keep its `previews` block for branch previews. Connect `hypo-labs/scena` and set the build options in the worker's **Settings → Build** panel.

| Setting | Value |
| --- | --- |
| Worker name | `scena-site` |
| Production branch | `main` |
| Root directory | `site` |
| Build command | `npm run build` |
| Production deploy command | `npx wrangler deploy` |
| Preview command | `npx wrangler preview` |
| Watch paths for both | `site/*`, `docs/*`, `CHANGELOG.md` |
| Build environment | `NODE_VERSION=24`, `SITE_URL=https://scena.marcos.id` |

Keep the full repository checkout available to the build so Astro can read the imported guides and changelog. Configure the deploy token in Cloudflare. Never commit its value.

After a push, check the commit SHA and result in **Builds**. Open the production URL or the branch URL from **Previews**. Check the Site workflow on GitHub separately. Workers Builds can publish before those tests finish.

If GitHub Actions starts and Workers Builds has no entry, first check the changed paths. Then open [Installed GitHub Apps](https://github.com/settings/installations) and select **Configure** next to **Cloudflare Workers & Pages**. Under **Repository access**, confirm the app can access `hypo-labs/scena`. Verify the fix with a matching push and look for that SHA in **Builds**.

## Publish or roll back manually

An operator can deploy the current checkout using the following commands from the repository root. Confirm that the account owns `scena-site` before deploying.

```sh
cd site
npm ci
npx wrangler login
npx wrangler whoami
SITE_URL=https://scena.marcos.id npm run build
npx wrangler deploy
```

To roll back production, open **Workers & Pages → scena-site → Deployments** and select **Rollback** on the last known good version. Check the live site and fix or revert the faulty commit on `main` before the next automatic deployment. [Cloudflare rollback guide](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

To publish on a different static host, set `SITE_URL` to its HTTPS origin before building. Serve `site/dist/` at the root with directory indexes and use `404.html` for missing routes.
