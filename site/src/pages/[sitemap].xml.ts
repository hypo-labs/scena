import type { APIRoute } from "astro";
import { pages } from "../../guides.ts";
import { examples } from "../../examples.ts";

export function getStaticPaths() {
  return process.env.SITE_URL ? [{ params: { sitemap: "sitemap" } }] : [];
}

export const GET: APIRoute = ({ site }) => {
  const urls = [
    ...pages.map(p => p.url),
    "/", "/show-hn/", "/examples/", "/examples/self-hosting/",
    ...examples.map(e => "/examples/" + e.slug + "/"),
  ];
  return new Response(
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    urls.map(url => "<url><loc>" + new URL(url, site) + "</loc></url>").join("") +
    "</urlset>",
    { headers: { "Content-Type": "application/xml" } },
  );
};
