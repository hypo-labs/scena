import "./theme.ts";
import { copyText, trackSetupCopy } from "./clipboard.ts";
const root = document.documentElement;

const small = matchMedia("(max-width:66rem)");
const menus = document.querySelectorAll("details");
function resetMenus() {
  for (const menu of menus) menu.open = !small.matches;
  const active = document.querySelector<HTMLElement>(
    ".chapters [aria-current]",
  );
  if (!small.matches && active) {
    const nav = active.closest("details")!;
    if (active.offsetTop + active.offsetHeight > nav.clientHeight) {
      nav.scrollTop = active.offsetTop - nav.clientHeight / 2;
    }
  }
}
resetMenus();
small.addEventListener("change", resetMenus);
for (const menu of menus) {
  menu.ontoggle = () => {
    if (small.matches && menu.open) {
      for (const other of menus) if (menu !== other) other.open = false;
    }
  };
  menu.addEventListener("click", (event) => {
    if (small.matches && (event.target as Element).closest("a"))
      menu.open = false;
  });
}

const headings = [
  ...document.querySelectorAll<HTMLAnchorElement>(".outline a[href^='#']"),
].map((link) => ({
  link,
  heading: document.getElementById(decodeURIComponent(link.hash.slice(1)))!,
}));
let current: HTMLAnchorElement | undefined;
function markHeading() {
  const bottom = scrollY + innerHeight >= root.scrollHeight - 1;
  const match = bottom
    ? headings.at(-1)
    : headings.findLast(
        ({ heading }) => heading.getBoundingClientRect().top <= 125,
      );
  if (current === match?.link) return;
  current?.removeAttribute("aria-current");
  current = match?.link;
  current?.setAttribute("aria-current", "location");
}
markHeading();
addEventListener("scroll", markHeading);
addEventListener("resize", markHeading);

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button.copy",
)) {
  const label = button.querySelector("span")!;
  const original = label.textContent;
  label.setAttribute("aria-live", "polite");
  button.onclick = async () => {
    button.disabled = true;
    try {
      const url = button.dataset.markdown;
      if (url) {
        const content = fetch(url).then(async (response) => {
          if (!response.ok) throw new Error("Markdown unavailable");
          return new Blob([await response.text()], { type: "text/plain" });
        });
        if (
          navigator.clipboard?.write &&
          typeof ClipboardItem !== "undefined"
        ) {
          await navigator.clipboard.write([
            new ClipboardItem({ "text/plain": content }),
          ]);
        } else {
          await copyText(await (await content).text());
        }
      } else {
        const text = button.closest(".example")!.querySelector("code")!.textContent!.trimEnd();
        await copyText(text);
        trackSetupCopy(button);
      }
      label.textContent = "Copied";
    } catch {
      label.textContent = "Copy failed";
    }
    setTimeout(() => {
      label.textContent = original;
      button.disabled = button.closest(".example")?.getAttribute("data-invalid") === "true";
    }, 1500);
  };
}

type Entry = {
  title: string;
  group: string;
  url: string;
  description: string;
  text: string;
};
let index: Entry[] = [];
const search = document.querySelector<HTMLButtonElement>("#search")!;
const dialog = document.querySelector("dialog")!;
const field = dialog.querySelector("input")!;
const searchStatus = dialog.querySelector("p")!;
const results = dialog.querySelector("nav")!;
if (/Mac|iPhone|iPad/.test(navigator.platform))
  search.querySelector("kbd")!.textContent = "⌘ K";

function renderResults() {
  if (!index.length) return;
  const query = field.value.trim().toLowerCase();
  const terms = query.split(/\s+/);
  const hits = index.filter((entry) => {
    const text = [entry.title, entry.group, entry.description, entry.text]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const rank = (entry: Entry) =>
    Number(entry.title.toLowerCase().includes(query));
  hits.sort((a, b) => rank(b) - rank(a));
  searchStatus.textContent = !hits.length
    ? "No matches. Try a shorter search."
    : query
      ? `${hits.length} ${hits.length === 1 ? "result" : "results"}`
      : "All docs";
  results.replaceChildren(
    ...hits.map((entry) => {
      const link = document.createElement("a");
      link.href = entry.url;
      const snippet = document.createElement("span");
      const offset = query ? entry.text.toLowerCase().indexOf(query) : -1;
      snippet.textContent =
        offset < 0 || rank(entry)
          ? entry.description
          : (offset > 36 ? "…" : "") +
            entry.text.slice(Math.max(0, offset - 36), offset + 100);
      link.append(entry.title, snippet);
      return link;
    }),
  );
  results.scrollTop = 0;
}
field.oninput = renderResults;

search.onclick = async () => {
  dialog.showModal();
  field.select();
  if (index.length) return;
  searchStatus.textContent = "Loading docs…";
  try {
    const response = await fetch("/search.json");
    if (!response.ok) throw new Error("Search unavailable");
    index = await response.json();
    renderResults();
  } catch {
    searchStatus.textContent =
      "Couldn’t load the docs. Reopen search to try again.";
  }
};
dialog.querySelector("button")!.onclick = () => dialog.close();
dialog.onclick = (event) => {
  if (event.target === dialog || (event.target as Element).closest("a"))
    dialog.close();
};
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (dialog.open) dialog.close();
    else search.click();
  }
  if (!dialog.open || event.isComposing) return;
  const links = [...results.querySelectorAll("a")];
  if (event.key === "Enter" && document.activeElement === field)
    links[0]?.click();
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const index = links.findIndex((link) => link === document.activeElement);
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    (links[next] ?? field).focus();
  }
});
