import { prepareFilm } from "./film.ts";
import { defineConfig } from "astro/config";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  site: new URL(process.env.SITE_URL || "https://scena.hypolabs.co").origin,
  output: "static",
  integrations: [{ name: "scena:film", hooks: { "astro:build:done": prepareFilm() } }],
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
          if (!importer || !/\/(shared|clipboard|theme)\.ts$/.test(id)) return;
          const resolved = await this.resolve(id, importer, { skipSelf: true });
          if (resolved) return resolved.id + "?entry=" + encodeURIComponent(importer);
        },
      },
    ],
  },
});
