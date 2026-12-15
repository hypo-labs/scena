import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

// The Workers asset binding can omit Content-Length. Bundle the exact size
// with the worker so a two-byte probe never has to buffer the entire film.
const film = new URL("./public/assets/scena-film.mp4", import.meta.url);
mkdirSync(new URL("./.astro/", import.meta.url), { recursive: true });
writeFileSync(new URL("./.astro/film-size.json", import.meta.url), JSON.stringify(statSync(film).size));

// Existing Workers Builds still supply the original workers.dev URL.
const origin = process.env.SITE_URL && new URL(process.env.SITE_URL).origin;
export default defineConfig({
  site: origin === "https://scena-site.marcosoliveira.workers.dev"
    ? "https://scena.marcos.id"
    : origin,
  output: "static",
  devToolbar: { enabled: false },
  server: { port: Number(process.env.PORT || 4184) },
  vite: {
    plugins: [
      tailwindcss(),
      {
        name: "scena:standalone-scripts",
        apply: "build",
        enforce: "pre",
        applyToEnvironment: (env) => env.name === "client",
        // Bundle tiny helpers into each independent entry instead of
        // discovering additional JS requests after the first download.
        async resolveId(id, importer) {
          if (!importer || !/\/(shared|clipboard)\.ts$/.test(id)) return;
          const resolved = await this.resolve(id, importer, { skipSelf: true });
          if (resolved) return resolved.id + "?entry=" + encodeURIComponent(importer);
        },
      },
    ],
  },
});
