# Develop and publish the Scena site

The public site runs on Vercel at [scena.hypolabs.co](https://scena.hypolabs.co/). Astro builds the home page, examples, and docs into `site/dist/`. The Scena review app in `web/` has its own build.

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
| [Interactive hosting guide](https://scena.hypolabs.co/examples/self-hosting/) | `site/src/samples/self-hosting.html`, `site/examples/self-hosting.*` and `site/self-hosting.ts` |
| Guides and navigation | `site/pages/` and the ordered groups in `site/guides.ts` |
| Imported guides | Files under `docs/` and `CHANGELOG.md`, listed in the `imported` map in `site/guides.ts` |
| Fonts and artwork | `site/public/assets/`, including font licenses |

After changing the logo or hero ribbons, run `npm --prefix site run build`, then `(cd site && node render-social.ts)`. Check the 1200 × 630 preview in `site/public/assets/scena.png` and commit it. Bump the image URL version in `Page.astro` so link previews pick up the new artwork.

The hosting guide shares its markup, styles and script with the downloadable
HTML file. The portable version embeds the illustration, fonts and licenses.
After editing it, test the switches and deployment choices offline. Run
`scena open site/dist/examples/self-hosting/artifact.html --local` to check the review.

Keep guide headings unique within each page. Test all three artifacts after changing shared markup. Use the `tw:` prefix for Tailwind utilities. Keep typography, responsive layout rules, and motion in the page stylesheets.

## Replace the homepage film

Keep the master at `site/public/assets/scena-film.mp4`. The player uses native HLS where available and falls back to the MP4. The build splits the file at keyframes and writes a versioned playlist. Vercel serves the full MP4 and HLS segments as static files.

Use H.264 video with four-second closed GOPs and AAC audio. For a 60 fps source with matching audio and video lengths, run this from the repository root.

```sh
ffmpeg -i master.mov -c:v libx264 -pix_fmt yuv420p -crf 16 -g 240 -sc_threshold 0 \
  -c:a aac -ar 48000 -b:a 192k \
  -movflags +frag_keyframe+delay_moov+default_base_moof+global_sidx \
  site/public/assets/scena-film.mp4
```

Update the poster and English captions with the film. If the runtime changes, update the duration in `Hero.astro` and `Canvas.astro`. Test playback and seeking with the built site.

## Add a release demo

For releases with visible workflow changes, follow the
[Scena video skill](../../.agents/skills/scena-video/SKILL.md) to record the real UI
and prepare branded videos for the changelog. The release workflow attaches the
version's MP4 demos to the GitHub release. The site tests check playback and seeking.

## Verify a build

```sh
npm --prefix site exec -- playwright install chromium
npm --prefix site test
npm --prefix site run preview
```

The test suite builds the site, checks links and browser flows, and verifies video ranges. Set `CHROMIUM_PATH` to use an existing Chromium executable. The preview serves the built files on loopback. Set `HOST` to the machine's Tailscale IP to share them with devices that can reach that address and port.

## Automatic deployments

The [Scena project on Vercel](https://vercel.com/mps-dev/scena) builds from
`hypo-labs/scena`. Pushes to `main` publish production. Other branches get
preview deployments. GitHub Actions runs the Site tests separately.

The routing configuration lives in [`site/vercel.json`](../../site/vercel.json).
The project uses these build settings.

| Setting | Value |
| --- | --- |
| Framework | Astro |
| Production branch | `main` |
| Root directory | `site` |
| Build command | `npm run build` |
| Output directory | `dist` |
| Node.js version | 24 |
| Include files outside the root directory | Enabled |
| Production site URL | `https://scena.hypolabs.co` |

Keep the full repository checkout available so Astro can read the imported
guides and changelog. Astro uses the production site URL by default.
Set `SITE_URL` before building for a different static host.

After a push, check the commit SHA and result under **Deployments** in Vercel.
Open the deployment and check the home page, a direct docs link, search,
the 404 page, a download, and video seeking. Check the Site workflow on
GitHub separately.

## Roll back production

Open the Scena project on Vercel and select the previous working production
deployment. Use **Instant Rollback**, then verify the live site. Fix or revert
the faulty commit on `main` before the next production deployment.

To publish on a different static host, set `SITE_URL` to its HTTPS origin before
building. Serve `site/dist/` at the root with directory indexes and use
`404.html` for missing routes.
