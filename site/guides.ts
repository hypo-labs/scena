import { dirname, normalize, join } from "node:path";
import MarkdownIt from "markdown-it";
import type { Page } from "./reader.ts";
import { diagram } from "./maps.ts";

const repo = "https://github.com/hypo-labs/scena";
const sources = import.meta.glob<string>(
  ["./pages/*.md", "../docs/{misc,product}/*.md", "../CHANGELOG.md"],
  { eager: true, query: "?raw", import: "default" },
);
export const stripped = (s: string) =>
  s
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .trim();
const groups: Record<string, string[]> = {
  "Get started": ["introduction", "quickstart", "start", "install", "update"],
  Create: ["agents", "artifacts", "tastes", "portability"],
  "Local reviews": ["local", "profiles", "review", "threads", "delivery"],
  Collaborate: [
    "canvas",
    "sharing",
    "publishing",
    "authentication",
  ],
  Hosting: [
    "deploy",
    "authenticated-hosting",
    "portainer",
    "fly",
    "self-hosting",
    "operations",
  ],
  Reference: [
    "cli",
    "configuration",
    "troubleshooting",
    "architecture",
    "changelog",
  ],
};
const imported: Record<string, [string, string]> = {
  start: ["docs/misc/howto-start.md", "Choose a review setup"],
  review: ["docs/product/review-ui.md", "Review controls"],
  delivery: ["docs/misc/howto-local-review.md", "Agent delivery"],
  canvas: ["docs/misc/howto-canvas.md", "Canvas"],
  operations: ["docs/misc/howto-harden.md", "Maintain a hosted instance"],
  deploy: ["docs/misc/howto-self-host.md", "Self-hosting"],
  portainer: ["docs/misc/howto-portainer.md", "Portainer"],
  fly: ["docs/misc/howto-fly.md", "Fly.io"],
  "self-hosting": ["docs/misc/howto-hosted-review.md", "Trusted private server"],
  "authenticated-hosting": [
    "docs/misc/howto-authenticated-hosting.md",
    "Authenticated hosting",
  ],
  changelog: ["CHANGELOG.md", "Changelog"],
};
const route = (slug: string) =>
  slug === "introduction"
    ? "/docs/"
    : slug === "changelog"
      ? "/changelog/"
      : "/docs/" + slug + "/";
const markdown = new MarkdownIt({ html: true });
markdown.renderer.rules.heading_open = (tokens, i) => {
  const id = tokens[i + 1].content
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return "<" + tokens[i].tag + ' id="' + id + '">';
};
function content(slug: string, group: string): Page {
  const [file, label] = imported[slug] ?? ["site/pages/" + slug + ".md", ""];
  const path = file.startsWith("site/") ? file.replace("site/", "./") : "../" + file;
  let md = sources[path];
  if (!md) throw new Error("Missing guide: " + file);
  const title = label || md.split("\n")[0].slice(2);
  if (slug === "delivery")
    md =
      "# Agent delivery\n\nUse the local CLI to read threads or send comments to a coding agent. [Set up the agent](/docs/agents/) first.\n\n" +
      md.slice(
        md.indexOf("## Read all comments"),
        md.indexOf("## Read a review on another device"),
      );
  if (slug === "changelog")
    md = md.replace(
      "# Changelog",
      "# Changelog\n\nSee what changed for artifact authors, reviewers, and people running their own Scena server.",
    );
  if (slug === "self-hosting")
    md =
      md.replace("## Requirements", "<!-- hosted -->\n\n## Requirements") +
      "\n\nSee [backup, restore and updates](/docs/operations/) before changing the server.\n";
  if (slug === "review")
    md = md.replace(
      "## Use the artifact",
      "<!-- toolbar -->\n\n## Use the artifact",
    );
  md = md
    .replace(/^# .+/, "# " + title)
    .replace(/\]\(([^)]+)\)/g, (original, link: string) => {
      if (/^(?:[a-z]+:|#|\/)/i.test(link)) return original;
      const [rel, hash] = link.split("#");
      const path = normalize(join(dirname(file), rel));
      const found = path === "docs/misc/howto-install.md"
        ? "install"
        : Object.keys(imported).find((k) => imported[k][0] === path);
      const internal =
        path === "docs/misc/howto-local-review.md"
          ? "local"
          : path === "docs/product/artifact-authoring.md"
            ? "artifacts"
            : found;
      return (
        "](" +
        (internal ? route(internal) : repo + "/blob/main/" + path) +
        (hash && internal !== "local" ? "#" + hash : "") +
        ")"
      );
    });
  let html = markdown
    .render(md)
    .replace(/<!-- (loop|hosted|toolbar) -->/g, (_, name) => diagram(name));
  if (slug === "self-hosting" || slug === "deploy") {
    const deploy = slug === "deploy";
    const heading = deploy
      ? "generate-a-compose-directory"
      : "behind-a-reverse-proxy-on-a-private-network";
    const start = html.indexOf(`id="${heading}"`);
    const index = html.indexOf("<pre>", start);
    if (start < 0 || index < 0) throw new Error("Missing example for " + heading);
    const options = deploy
      ? `<label>HTTPS proxy<select name="proxy"><option value="caddy">Bundled Caddy</option><option value="external">Existing host proxy</option></select></label>
         <label>Sign-in<select name="provider"><option value="google">Google</option><option value="local">OpenID Connect</option></select></label>
         <label hidden>Issuer URL<input name="issuer" type="url" spellcheck="false" value="https://login.example.org/realms/reviews"></label>
         <p id="callback" aria-live="polite"></p>`
      : "";
    html =
      html.slice(0, index) +
      `<form id="origins" hidden autocomplete="off">
        <label>App hostname<input name="app" spellcheck="false" value="scena.example.lan"></label>
        <label>Preview hostname<input name="preview" spellcheck="false" value="scena-preview.example.lan"></label>
        ${options}<output aria-live="polite"></output>
      </form>` +
      html.slice(index);
  }
  const description = stripped(
    html.match(/<p>([\s\S]+?)<\/p>/)?.[1] || title,
  ).slice(0, 220);
  const url = route(slug);
  return {
    markdown: md.replace(/<!-- .+ -->/g, ""),
    url,
    title,
    group,
    html,
    description,
    source: repo + "/edit/main/" + file,
  };
}
export const pages = Object.entries(groups).flatMap(([group, slugs]) =>
  slugs.map((s) => content(s, group)),
);
