const laptop = document.querySelector("#laptop");
const server = document.querySelector("#server");
const experiment = document.querySelector("#experiment");
const resultTitle = experiment.querySelector("h3");
const resultText = experiment.querySelector(".result p");
const initial = [resultTitle.textContent, resultText.textContent];
const on = (control) => control.getAttribute("aria-pressed") === "true";
for (const control of [laptop, server]) {
  control.addEventListener("click", () => {
    control.setAttribute("aria-pressed", String(!on(control)));
    control.textContent = on(control) ? "On" : "Off";
    experiment.classList.toggle("closed", !on(laptop));
    experiment.classList.toggle("down", !on(server));
    document.querySelector("#access").textContent = on(server)
      ? "Can review"
      : "Offline";
    const [title, detail] = !on(server)
      ? [
          "The link needs the server.",
          "Your teammate can’t open the review or post comments. Start Scena again with the same database and artifact storage to bring back the review and its discussion.",
        ]
      : !on(laptop)
        ? [
            "The review stays open.",
            "Your teammate can still read and comment. When you return, publish your edits to the same review ID to keep the link and conversation.",
          ]
        : initial;
    resultTitle.textContent = title;
    resultText.textContent = detail;
  });
}
const find = (selector) => document.querySelector(selector);
const recipeTitle = find("#recipe h3");
const recipeText = find("#recipe p");
const guide = find("#guide");
const authenticated = {
  routing: find("#routing").textContent,
  access: find("#app-access").textContent,
  app: "reviews.example.org",
  preview: "preview.example.org",
};
const privateNetwork = {
  routing:
    "Bind two HTTP ports to the same private IPv4 address. Your teammate opens the app link and their browser connects to the preview port.",
  access:
    "Anyone who can reach this address can read, publish, edit, and download all reviews.",
  app: "192.168.1.20:8787",
  preview: "192.168.1.20:8788",
};
const recipes = {
  compose: [recipeTitle.textContent, recipeText.textContent, "deploy"],
  private: [
    "A Docker host on your network",
    "Use a stable IPv4 address on your trusted LAN or VPN. The app and preview use two ports on that address.",
    "self-hosting",
  ],
  portainer: [
    "A Docker host with Portainer",
    "Choose Docker Standalone. Connect the stack to your proxy network and keep the data directory on that host. Import the generated files in Portainer.",
    "portainer",
  ],
  fly: [
    "One Fly Machine and a volume",
    "Choose a region for both. The wizard writes two configuration files. Prepare the volume first, then deploy the app and connect both names.",
    "fly",
  ],
};
const choices = document.querySelectorAll("[data-host]");
choices.forEach((choice) => {
  choice.addEventListener("click", () => {
    choices.forEach((item) =>
      item.setAttribute("aria-pressed", String(item === choice)),
    );
    const host = choice.dataset.host;
    const [title, description, slug] = recipes[host];
    const privateIp = host === "private";
    const route = privateIp ? privateNetwork : authenticated;
    recipeTitle.textContent = title;
    recipeText.textContent = description;
    find("#routing").textContent = route.routing;
    find("#app-access").textContent = route.access;
    find("#app-address").textContent = route.app;
    find("#preview-address").textContent = route.preview;
    find("#authenticated-steps").hidden = privateIp;
    find("#private-steps").hidden = !privateIp;
    const path = "/docs/" + slug + "/";
    find("#guide-address").textContent = "scena.hypolabs.co" + path;
    if (guide) {
      guide.href = path;
      guide.textContent = "Set up " + choice.textContent + " →";
    }
    find("#recipe code").textContent = privateIp
      ? "scena hosted setup --headless --private-ip 192.168.1.20 --accept-full-access --output scena-private --deploy"
      : "scena hosted setup";
  });
});
