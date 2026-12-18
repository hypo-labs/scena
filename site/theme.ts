const theme = document.querySelector<HTMLSelectElement>(".theme select")!;
const root = document.documentElement;
theme.value = root.dataset.theme || "system";
theme.onchange = () => {
  root.dataset.theme = theme.value;
  try {
    localStorage.setItem("scena-theme", theme.value);
  } catch {
    // Private browsing can restrict storage.
  }
};
