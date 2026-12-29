declare global {
  interface Window {
    umami?: { track(name: string): void };
  }
}

// Only report a fixed event name after a successful copy, never clipboard text.
export function trackSetupCopy(button: HTMLElement) {
  const event = button.dataset.copyEvent;
  if (event) window.umami?.track(event);
}

// An HTTP preview over a tailnet can lack the secure-context Clipboard API.
export async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      /* use the selection fallback */
    }
  }
  const previous = document.activeElement;
  const area = document.createElement("textarea");
  area.readOnly = true;
  area.style.cssText = "position:fixed;top:0;left:-100vw;font-size:16px";
  area.value = value;
  document.body.append(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    area.setSelectionRange(0, value.length);
    if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
  } finally {
    area.remove();
    if (previous instanceof HTMLElement)
      previous.focus({ preventScroll: true });
  }
}
