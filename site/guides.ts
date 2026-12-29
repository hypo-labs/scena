import { dirname, normalize, join } from "node:path";
import MarkdownIt from "markdown-it";
import type { Page } from "./reader.ts";
import { diagram } from "./maps.ts";

const repo = "https://github.com/hypo-labs/scena";
const sources = import.meta.glob<string>(
  ["./pages/*.md", "../docs/misc/*.md", "../CHANGELOG.md"],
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
  "Get started": ["introduction", "install", "quickstart", "start", "update"],
  Create: ["agents", "artifacts", "tastes", "portability"],
  Review: ["local", "profiles", "review", "threads", "delivery"],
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
    "glossary",
    "cli",
    "configuration",
    "troubleshooting",
    "architecture",
    "changelog",
  ],
};
const imported: Record<string, [string, string]> = {
  start: ["docs/misc/howto-start.md", "Choose a review setup"],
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
// Long setup guides open with several steps. Give search results a complete summary.
const summaries: Partial<Record<string, string>> = {
  start: "Open a local HTML file, invite a guest, or review a prototype on a second device with your coding agent.",
  deploy: "Choose a self-hosting setup for Scena and generate a Docker Compose configuration with the CLI.",
  portainer: "Deploy Scena as a Portainer stack with separate HTTPS hostnames for the app and HTML previews.",
  fly: "Run Scena on Fly.io with a persistent volume for SQLite and a separate hostname for HTML previews.",
  "self-hosting": "Host Scena on a trusted network or VPN. Anyone who can reach the server can read and edit all reviews.",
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
      "# Agent delivery\n\nConnect an agent to a local or hosted review to receive comments or process form responses. [Set up the agent](/docs/agents/) first.\n\n" +
      "## Read all comments in a review\n\nUse [Threads](/docs/threads/#find-and-read-a-thread) to read a conversation and its target evidence. The queue below delivers the comments you choose to send.\n\n" +
      md.slice(
        md.indexOf("## Send a comment to your agent"),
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
  md = md
    .replace(/^# .+/, "# " + title)
    .replace(/\]\(([^)]+)\)/g, (original, link: string) => {
      if (link.startsWith("https://scena.hypolabs.co/docs/"))
        return "](" + link.replace("https://scena.hypolabs.co", "")
          .replace(/^\/docs\/hardening\//, "/docs/operations/") + ")";
      if (/^(?:[a-z]+:|#|\/)/i.test(link)) return original;
      const [rel, hash] = link.split("#");
      const path = normalize(join(dirname(file), rel));
      if (path === "docs/misc/howto-local-review.md") {
        if (hash === "invite-a-guest-through-a-quick-tunnel")
          return "](/docs/sharing/#invite-a-guest)";
        if (hash === "browser-link-fields")
          return "](/docs/delivery/#browser-link-fields)";
        if (!hash) return "](/docs/local/)";
        // A source-only section must retain its anchor on the source document.
        return "](" + repo + "/blob/main/" + path + "#" + hash + ")";
      }
      const internal = Object.keys(imported).find((k) => imported[k][0] === path);
      return (
        "](" +
        (internal ? route(internal) : repo + "/blob/main/" + path) +
        (hash ? "#" + hash : "") +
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
  const description = summaries[slug] ?? stripped(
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
