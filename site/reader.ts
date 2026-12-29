export type Page = {
  url: string;
  title: string;
  group: string;
  description: string;
  html: string;
  source: string;
  markdown: string;
};

const paths = {
  external: "M6 18 18 6M6 6h12v12",
  arrow: "M3 12h18m-7-7 7 7-7 7",
  down: "m6 9 6 6 6-6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
  close: "M5 5l14 14M5 19 19 5",
  link: "m9 15 6-6M11 6l2-2a5 5 0 0 1 7 7l-2 2m-5 5-2 2a5 5 0 0 1-7-7l2-2",
  copy: "M9 9h12v12H9zM15 5V3H3v12h2",
  system: "M2 4h20v13H2zM12 17v3M8 20h8",
  light:
    "M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  dark: "M21 14A9.5 9.5 0 0 1 10 3 9.2 9.2 0 1 0 21 14Z",
};

export function icon(name: keyof typeof paths) {
  return `<svg class="icon ${name}" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

export function article(html: string) {
  const entries: string[] = [];
  const body = html
    .replace(
      /<h([23]) id="([^"]+)">([\s\S]*?)<\/h\1>/g,
      (_, level, id, label) => {
        const title = label.replace(/<[^>]+>/g, "");
        entries.push(`<a class="level-${level}" href="#${id}">${title}</a>`);
        return `<h${level} id="${id}">${label}<a class="anchor" href="#${id}" aria-label="Link to ${title.replaceAll('"', "&quot;")}">${icon("link")}</a></h${level}>`;
      },
    )
    .replace(
      /<pre><code(?: class="language-([\w+-]+)")?>[\s\S]*?<\/code><\/pre>/g,
      (pre, language) => {
        const event = pre.includes(">Install Scena and its skill from ")
          ? ' data-copy-event="setup_prompt_copy"'
          : pre.includes(">npx skills add hypo-labs/scena ") || pre.includes(" --with-skill")
            ? ' data-copy-event="skill_install_copy"'
            : "";
        return `<div class="example"><div><span>${language === "sh" ? "Shell" : language || "Code"}</span>
      <button class="copy" aria-label="Copy code"${event}>${icon("copy")}<span>Copy</span></button></div>${pre}</div>`;
      },
    )
    .replaceAll("<table>", '<div class="table-scroll"><table>')
    .replaceAll("</table>", "</table></div>");
  return { body, outline: entries.join("") };
}
