import "./theme.ts";
export function $<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

export function all<T extends Element = HTMLElement>(
  selector: string,
  root: ParentNode = document,
): T[] {
  return [...root.querySelectorAll<T>(selector)];
}
const paths = {
  comment: "M3 4h18v13H8l-5 4zM12 7v7m-3-3.5h6",
  threads: "M3 3h13v10H9l-4 3v-3H3zM19 8h2v10h-2v3l-4-3h-5v-2",
  close: "M6 6l12 12M6 18 18 6",
  down: "M6 9l6 6 6-6",
  browser: "M2 4h20v16H2zM2 9h20M6 6.5h.1M9 6.5h.1",
  edge: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  origin: "M3 4h18v6H3zM3 14h18v6H3zM6 7h1M6 17h1",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  terminal: "M4 5l7 7-7 7m9-1h8",
  menu: "M2 7h20M2 17h20",
  expand: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  replay: "M3 10a9 9 0 1 1 2 8M3 4v6h6",
  play: "M5 3l15 9-15 9z",
  pause: "M6 4h3v16H6zM15 4h3v16h-3z",
  pointer: "M2 2l9 20 2-9 9-2z",
  github:
    "M12 1a11 11 0 0 0-3.5 21.45c.55.1.75-.24.75-.53v-2c-3 .66-3.7-1.29-3.7-1.29-.5-1.28-1.22-1.62-1.22-1.62-1-.68.08-.67.08-.67 1.1.08 1.68 1.14 1.68 1.14.99 1.68 2.58 1.2 3.2.92.1-.71.38-1.2.7-1.47-2.45-.28-5-1.22-5-5.43 0-1.2.42-2.19 1.12-2.96-.11-.28-.49-1.4.1-2.93 0 0 .93-.3 3.03 1.13a10.6 10.6 0 0 1 5.52 0C16.85 5.31 17.78 5.6 17.78 5.6c.59 1.53.21 2.65.1 2.93.71.77 1.13 1.76 1.13 2.96 0 4.22-2.58 5.15-5.03 5.42.4.34.75 1.01.75 2.04v2.97c0 .3.2.64.76.53A11 11 0 0 0 12 1z",
};
type Icon = keyof typeof paths;

function isIcon(key: string | undefined): key is Icon {
  return Boolean(key && Object.hasOwn(paths, key));
}

export function icon(k: Icon) {
  const fill = ["play", "pause", "github", "pointer"].includes(k);
  return (
    '<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" stroke="' +
    (k === "pointer" ? "white" : fill ? "none" : "currentColor") +
    '" fill="' +
    (fill ? "currentColor" : "none") +
    '" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="' +
    paths[k] +
    '"/></svg>'
  );
}
all("[data-i]").forEach((element) => {
  const name = element.dataset.i;
  if (isIcon(name)) element.innerHTML = icon(name);
});
const menu = $<HTMLButtonElement>("#menu");
const nav = $("nav");
menu.onclick = () =>
  menu.setAttribute("aria-expanded", String(nav.classList.toggle("open")));
nav.onclick = () => {
  nav.classList.remove("open");
  menu.setAttribute("aria-expanded", "false");
};
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && nav.classList.contains("open")) {
    menu.click();
    menu.focus();
  }
});
