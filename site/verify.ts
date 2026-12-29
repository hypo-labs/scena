import { verifyVideo } from "./verify-video.ts";
import { verifyMobile } from "./verify-mobile.ts";
import { chromium } from "playwright";
import { strict as assert } from "node:assert";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { once } from "node:events";
import { serve } from "./serve.ts";
import { gzipSync } from "node:zlib";
const docs = JSON.parse(readFileSync("dist/search.json", "utf8")) as Array<{
  url: string;
}>;
const site = new URL(process.env.SITE_URL || "https://scena.hypolabs.co");
const production = site.origin === "https://scena.hypolabs.co";
const routes = [
  "/",
  "/show-hn/",
  "/examples/",
  "/examples/self-hosting/",
  ...["river", "diagram", "essay"].map((name) => "/examples/" + name + "/"),
  ...docs.map((d) => d.url),
];
await verifyVideo();
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH ||
    (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
});
const server = serve(0);
try {
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const context = await browser.newContext({
    baseURL: origin,
    reducedMotion: "reduce",
    permissions: ["clipboard-write", "clipboard-read"],
  });
  await verifyMobile(browser, origin);
  const page = await context.newPage();
  page.setDefaultTimeout(3500);
  const issues = new Set<string>();
  page.on("pageerror", (error) => issues.add(page.url() + " " + error.message));
  page.on("response", (resp) => {
    if (resp.status() >= 400 && !resp.url().endsWith("/not-found/"))
      issues.add(resp.url());
  });
  for (const url of routes) {
    await page.goto(url);
    const result = await page.evaluate(() => {
      const ids = [...document.querySelectorAll("[id]")].map((e) => e.id);
      return {
        dupes: ids.filter((id, i) => ids.indexOf(id) !== i),
        links: [...document.links]
          .map((a) => a.href)
          .filter((h) => h.startsWith(location.origin)),
      };
    });
    assert.equal(await page.locator('meta[property="og:url"]').getAttribute("content"), new URL(url, site).href);
    assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"), new URL("/assets/scena.png?v=3", site).href);
    if (result.dupes.length) issues.add("Duplicate IDs " + url + result.dupes);
    for (const link of result.links) {
      const { pathname, hash } = new URL(link);
      const file =
        "dist" + pathname + (pathname.endsWith("/") ? "index.html" : "");
      if (
        !existsSync(file) ||
        (hash &&
          !readFileSync(file, "utf8").includes('id="' + hash.slice(1) + '"'))
      )
        issues.add(url + " links to missing " + pathname + hash);
    }
    for (const width of [1440, 768, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const extra = await page.evaluate(async () => {
        await document.fonts.ready;
        return document.documentElement.scrollWidth - innerWidth;
      });
      if (extra > 1) issues.add(url + " overflow " + width + " by " + extra);
    }
  }
  // The artifact comes first. Scrolling to Canvas switches the active demo.
  await page.goto("/");
  const demos = page.locator(".artifact-film, .checkout-film");
  assert.equal(await demos.count(), 2);
  for (const demo of await demos.all()) {
    assert(await demo.evaluate((el: HTMLVideoElement) =>
      el.muted && el.playsInline && el.controls && el.paused && el.loop));
    const poster = await demo.evaluate((el: HTMLVideoElement) => el.poster);
    assert.equal((await fetch(poster)).status, 200);
  }
  if (await demos.first().evaluate((el: HTMLVideoElement) => el.canPlayType('video/mp4; codecs="avc1.64002A"'))) {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.reload();
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>(".artifact-film")!.currentTime > 0);
    await demos.last().evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>(".checkout-film")!.currentTime > 0);
    assert(await demos.first().evaluate((el: HTMLVideoElement) => el.paused));
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.waitForFunction(() => !document.querySelector<HTMLVideoElement>(".artifact-film")!.paused);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>(".artifact-film")!.paused);
  }

  // Stub the tracker only after testing all routes with the real domain restriction.
  if (production) {
    await page.route("**/umami.js", route => route.fulfill({
      contentType: "application/javascript",
      body: `window.umami = { track(...args) {
        const events = JSON.parse(sessionStorage.events || "[]");
        sessionStorage.events = JSON.stringify([...events, args]);
      }}`,
    }));
  }
  const events = () => page.evaluate(() => JSON.parse(sessionStorage.events || "[]"));
  await page.goto("/");
  if (production) {
    await page.evaluate(() => {
      const video = document.querySelector("#quickstart")!;
      for (const event of ["playing", "playing", "ended"]) video.dispatchEvent(new Event(event));
      for (const selector of ['header a[aria-label="GitHub"]', '#install a[href="/docs/quickstart/"]']) {
        const link = document.querySelector<HTMLAnchorElement>(selector)!;
        link.addEventListener("click", event => event.preventDefault(), { once: true });
        link.click();
      }
    });
    assert.deepEqual(await events(), [
      ["demo_play", { demo: "quickstart" }],
      ["demo_complete", { demo: "quickstart" }],
      ["github_click"],
      ["quickstart_open"],
    ]);
    await page.evaluate(() => sessionStorage.removeItem("events"));
  }
  for (const selector of ["#copySetup", "#watch", "#formats button", "#cover i"]) {
    const control = page.locator(selector).first();
    await control.waitFor({ state: "attached" });
    assert.equal(await control.evaluate((el) => getComputedStyle(el).borderRadius), "9px", selector);
  }
  assert.equal(await page.locator("#demo").evaluate((el) => getComputedStyle(el).borderRadius), "13px");
  const setupPrompt = (await page.locator("#install .agent-line code").innerText()).trim();
  assert.match(setupPrompt, /Confirm before uploading/);
  await page.getByRole("button", { name: "Copy setup prompt" }).press("Enter");
  await page.locator("#install .copied").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), setupPrompt);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
    Object.defineProperty(document, "execCommand", { value: () => false });
  });
  await page.click("#copySetup");
  await page.getByText("Copy failed. Copy the selected text manually.").waitFor();
  assert.equal(await page.evaluate(() => getSelection()?.toString()), setupPrompt);

  // The successful copy counts once. The failed fallback and selected text do not.
  assert.deepEqual(await events(), production ? [["setup_prompt_copy"]] : []);
  await page.goto("/docs/quickstart/");
  assert.equal(await page.locator("#search").evaluate((el) => getComputedStyle(el).borderRadius), "9px");
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await page.locator(".example button").click();
  await page.locator(".example button").getByText("Copied").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), setupPrompt);
  assert.deepEqual(await events(), production ? [["setup_prompt_copy"], ["setup_prompt_copy"]] : []);
  const local = page.getByText(/Start here for a private draft/);
  const remote = page.getByText(/Use a server when teammates/);
  assert(await local.isVisible() && await remote.isHidden());
  await page.getByLabel("Existing server").check();
  assert(await remote.isVisible() && await local.isHidden());
  await page.getByLabel("This computer").check();
  assert(await local.isVisible() && await remote.isHidden());
  await page.goto("/docs/start/");
  assert.equal(
    await page.getByRole("link", { name: "create a guest invite" }).getAttribute("href"),
    "/docs/sharing/#invite-a-guest",
  );
  await page.goto("/docs/canvas/");
  assert.equal(
    await page.getByRole("link", { name: "browser link fields" }).getAttribute("href"),
    "/docs/delivery/#browser-link-fields",
  );
  await page.goto("/changelog/");
  for (const video of await page.locator("article video").all()) {
    const sources = await video.locator("source").all();
    assert(sources.length, "Missing release video sources");
    for (const element of sources) {
      const source = await element.getAttribute("src");
      assert(source?.startsWith("/assets/releases/"), "Missing release video source");
      const response = await page.request.get(origin + source, { headers: { Range: "bytes=0-1023" } });
      assert.equal(response.status(), 206, "Release video must support seeking");
      assert.match(response.headers()["content-type"], /^video\/(mp4|webm)/);
    }
    const duration = await video.evaluate(async (element: HTMLVideoElement) => {
      element.muted = true;
      await element.play();
      element.pause();
      element.currentTime = element.duration / 2;
      return element.duration;
    });
    assert(Number.isFinite(duration) && duration > 0, "Release video has no duration");
    await page.waitForFunction(element => {
      const video = element as HTMLVideoElement;
      return !video.seeking && Math.abs(video.currentTime - video.duration / 2) < 1;
    }, await video.elementHandle());
  }
  for (const url of ["/", "/docs/", "/docs/deploy/", "/examples/"]) {
    await page.goto(url);
    await page.locator(".hosting-callout").click();
    await page.waitForURL("**/examples/self-hosting/");
  }
  await page.click("#laptop");
  assert.match(await page.locator(".result").innerText(), /stays open/);
  await page.click("#server");
  assert.equal(await page.locator("#access").innerText(), "Offline");
  await page.click("#server");
  assert.equal(await page.locator("#access").innerText(), "Can review");
  for (const [label, target] of [["Portainer", "portainer"], ["Fly.io", "fly"], ["Compose", "compose"]]) {
    await page.getByRole("button", { name: label }).click();
    assert.equal(await page.locator("#guide").getAttribute("href"), "/docs/" + (target === "compose" ? "deploy" : target) + "/");
    assert.equal(await page.locator("#recipe code").innerText(), "scena hosted setup");
  }
  await page.click('[data-host="private"]');
  assert.equal(await page.locator("#guide").getAttribute("href"), "/docs/self-hosting/");
  assert.match(await page.locator("#recipe code").innerText(), /--headless --private-ip .* --accept-full-access/);
  assert.equal(await page.locator("#app-address").innerText(), "192.168.1.20:8787");
  assert.equal(await page.locator("#preview-address").innerText(), "192.168.1.20:8788");
  assert(await page.isHidden("#authenticated-steps"));
  const saved = page.waitForEvent("download");
  await page.click("a[download]");
  const copy = await saved;
  assert.equal(copy.suggestedFilename(), "self-hosting.html");
  if (production) assert.deepEqual((await events()).at(-1), ["example_download"]);
  const offline = await browser.newContext({
    offline: true,
    viewport: { width: 320, height: 640 },
  });
  const artifact = await offline.newPage();
  await artifact.setContent(readFileSync(await copy.path(), "utf8"));
  await artifact.click("#laptop", { timeout: 3500 });
  assert.match(await artifact.locator(".result").innerText(), /stays open/);
  assert(await artifact.locator("img").evaluate((img) => img instanceof HTMLImageElement && img.naturalWidth > 0));
  await artifact.click('[data-host="private"]');
  assert.match(await artifact.locator("#recipe code").innerText(), /--accept-full-access/);
  assert.match(await artifact.locator("#app-access").innerText(), /download all reviews/);
  assert(await artifact.isVisible("#private-steps"));
  assert.equal(await artifact.locator("#guide-address").innerText(), "scena.hypolabs.co/docs/self-hosting/");
  assert(await artifact.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await artifact.click('[data-host="fly"]');
  assert(await artifact.isVisible("#authenticated-steps"));
  assert(await artifact.isHidden("#private-steps"));
  await offline.close();

  await page.goto("/docs/deploy/");
  await page.locator("#origins input").first().fill("reviews.team.test");
  assert.match(await page.locator("#origins + div code").innerText(), /--app reviews.team.test/);
  assert.match(await page.locator("#callback").innerText(), /reviews.team.test\/auth\/callback\/google/);
  await page.selectOption("#origins [name=provider]", "local");
  await page.selectOption("#origins [name=proxy]", "external");
  await page.fill("#origins [name=issuer]", "https://sso.team.test/oidc");
  assert.match(await page.locator("#callback").innerText(), /callback\/local/);
  const plan = await page.locator("#origins + div code").innerText();
  assert(plan.includes("--external-proxy") && plan.includes("https://sso.team.test/oidc"));
  const app = page.locator("#origins input").first();
  await app.fill("my--dry-run.team.test");
  assert((await page.locator("#origins + div code").innerText()).includes("--app my--dry-run.team.test"));
  await app.fill("reviews.team.test");
  await page.fill("#origins [name=issuer]", "https://sso.team.test/$(id)");
  assert(await page.locator("#origins + div button").isDisabled());
  await page.selectOption("#origins [name=provider]", "google");
  await page.fill("#origins [name=preview]", "reviews.team.test");
  assert(await page.locator("#origins + div button").isDisabled());
  const motion = await context.newPage();
  await motion.emulateMedia({ reducedMotion: "no-preference" });
  await motion.setViewportSize({ width: 390, height: 844 });
  await motion.goto("/");
  // The ribbon should flex without painting its hundreds of strands again.
  const ribbons = await motion.evaluate(async () => {
    const silk = document.querySelector(".silk")!;
    let strokes = 0;
    for (const canvas of silk.querySelectorAll("canvas")) {
      const context = canvas.getContext("2d")!;
      const stroke = context.stroke.bind(context);
      context.stroke = () => {
        strokes++;
        stroke();
      };
    }
    await new Promise(resolve => setTimeout(resolve, 250));
    return { active: silk.getAnimations({ subtree: true }).length, strokes };
  });
  assert(ribbons.active > 0);
  assert.equal(ribbons.strokes, 0);
  const animated = await motion.locator(".flow, .thread, #install .terminal, #self-host .terminal, .last").all();
  assert(animated.length >= 3);
  for (const element of animated) {
    await element.evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    await motion.waitForFunction(section =>
      section.getAnimations({ subtree: true }).length > 0,
      await element.elementHandle(), { timeout: 3500 });
    assert(await motion.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await motion.emulateMedia({ reducedMotion: "reduce" });
  await motion.waitForFunction(() => document.getAnimations().length === 0, null, {
    timeout: 3500,
  });
  await motion.close();

  // The mobile reader must reserve the correct space even on a slow connection.
  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.route("**/*.js", (route) => route.abort());
  await mobile.goto("/docs/");
  assert.equal(await mobile.locator(".layout details[open]").count(), 0);
  await mobile.locator(".chapters summary").click();
  assert(await mobile.locator('.chapters a[href="/docs/install/"]').isVisible());
  await mobile.close();

  const previousSize = page.viewportSize()!;
  const background = () => page.locator("html").evaluate(node => getComputedStyle(node).backgroundColor);
  await page.goto("/");
  for (const width of [781, 886, 1024, 1121]) {
    await page.setViewportSize({ width, height: 768 });
    await page.evaluate(() => document.fonts.ready);
    const nav = await page.locator("header nav").boundingBox();
    const actions = await page.locator("header > div").boundingBox();
    assert(nav && actions && nav.x + nav.width < actions.x, "Header overlap at " + width);
  }
  await page.setViewportSize(previousSize);
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await background(), "rgb(33, 30, 27)");
  await page.getByLabel("Color theme").selectOption("light");
  await page.goto("/examples/");
  assert.equal(await background(), "rgb(250, 249, 246)");
  await page.goto("/docs/install/");
  assert.equal(await page.getByLabel("Color theme").inputValue(), "light");
  await page.getByLabel("Color theme").selectOption("system");
  assert.equal(await background(), "rgb(33, 30, 27)");
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await background(), "rgb(250, 249, 246)");
  await page.click("#search");
  await page.fill("dialog input", "canvas");
  await page.waitForSelector('dialog a[href="/docs/canvas/"]');
  await page.keyboard.press("Enter");
  await page.waitForURL("**/docs/canvas/");
  assert.match(await page.locator("article").innerText(), /scena canvas new/);
  await page.click("#search");
  await page.fill("dialog input", "self-hosting");
  await page.waitForSelector("dialog a");
  await page.keyboard.press("Enter");
  await page.waitForURL("**/docs/deploy/");
  await page.locator('article a[href="/docs/self-hosting/"]').first().click();
  await page.waitForURL("**/docs/self-hosting/");
  await page.selectOption("select", "dark");
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.locator(".example button").first().click();
  assert.match(
    await page.evaluate(() => navigator.clipboard.readText()),
    /scena hosted setup --headless --private-ip/,
  );
  await page.fill(
    "#origins input:first-of-type >> nth=0",
    "scena-preview.example.lan",
  );
  assert(await page.locator("#origins + div button").isDisabled());
  await page.locator("#origins input").first().fill("team.example.lan");
  assert.match(
    await page.locator("#origins + div code").innerText(),
    /APP_URL=https:\/\/team.example.lan/,
  );
  await page.click(".outline summary");
  await page.click("button[data-markdown]");
  await page.waitForSelector('button[data-markdown]:has-text("Copied")');
  assert.match(
    await page.evaluate(() => navigator.clipboard.readText()),
    /^# Trusted private server/,
  );
  for (const slug of ["river", "diagram", "essay"]) {
    await page.goto("/examples/" + slug + "/");
    const preview = page.frameLocator("iframe");
    if (slug === "river") {
      const level = preview.locator("input");
      await level.press("End");
      assert.equal(await level.inputValue(), "100");
      assert.equal(await preview.locator("output").innerText(), "4.0 m");
    } else if (slug === "diagram") {
      await preview.getByText("Cache miss", { exact: true }).click();
      assert.match(
        await preview.locator(".routeFoot p").innerText(),
        /no fresh copy/,
      );
    } else {
      await preview.getByText("Original", { exact: true }).click();
      assert.match(await preview.locator("mark").innerText(), /different/);
    }
    const download = page.waitForEvent("download");
    await page.locator("a[download]").click();
    assert.equal(await (await download).failure(), null);
  }
  await page.goto("/");
  const film = page.locator("video#film");
  const videoURL = new URL((await page.locator("#film-error a").getAttribute("href"))!, origin);
  const fragment = await fetch(videoURL, { headers: { Range: "bytes=0-1" } });
  assert.equal(fragment.status, 206);
  assert.equal(fragment.headers.get("content-type"), "video/mp4");
  assert.match(fragment.headers.get("content-range")!, /^bytes 0-1\/\d+$/);
  assert.equal((await fragment.arrayBuffer()).byteLength, 2);
  assert(await film.evaluate((el: HTMLVideoElement) =>
    el.paused && !el.autoplay && el.preload === "none" && el.playsInline,
  ));
  assert(await page.locator("#cover").isHidden());
  await page.locator("#team-film summary").press("Enter");
  assert(await page.locator("#cover").isVisible());
  assert.equal(await page.locator("#canvas .link").getAttribute("href"), "/docs/canvas/");
  const quick = page.locator("#quickstart");
  assert(await quick.evaluate((v: HTMLVideoElement) => v.paused && v.playsInline && v.preload === "none"));
  assert.equal(await quick.locator('track[kind="captions"][srclang="en"]:not([default])').count(), 1);
  await page.locator("#watch").press("Enter");
  assert(await quick.evaluate(el => el === document.activeElement));
  // Chromium can support the MP4 container without decoding H.264 and AAC.
  if (await quick.evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.640020, mp4a.40.2"'))) {
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>("#quickstart")!.currentTime > 0, null, { timeout: 15000 });
    const duration = await quick.evaluate((v: HTMLVideoElement) => Math.round(v.duration));
    assert.equal(await page.locator("#watch span").textContent(), Math.floor(duration / 60) + ":" + String(duration % 60).padStart(2, "0"));
  }
  await page.locator("#cover").press("Enter");
  assert(await page.locator("#cover").isHidden());
  assert(await film.evaluate((el: HTMLVideoElement) => el.controls && el === document.activeElement));
  // Some bundled Chromium builds lack an H.264 decoder.
  if (await film.evaluate((el: HTMLVideoElement) => el.canPlayType('video/mp4; codecs="avc1.64002A"'))) {
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>("#film")!.currentTime > 0);
    await film.evaluate((el: HTMLVideoElement) => {
      el.pause();
      el.textTracks[0].mode = "showing";
    });
    await page.waitForFunction(() => document.querySelector<HTMLVideoElement>("#film")!.textTracks[0].cues?.length);
    const { seconds, captionEnd } = await film.evaluate((el: HTMLVideoElement) => {
      const cues = el.textTracks[0].cues!;
      return { seconds: Math.round(el.duration), captionEnd: cues[cues.length - 1].endTime };
    });
    const runtime = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    assert(await quick.evaluate((v: HTMLVideoElement) => v.paused));
    assert.equal(await page.locator("#cover span").textContent(), runtime);
    assert.equal(Math.round(captionEnd), seconds);
  }
  assert(await page.locator("#demo .comment").isVisible());
  assert(await page.locator("#demo .prompt").isHidden());
  assert(await page.locator("#demo .level").isHidden());
  assert(await page.locator(".proposal mark").isVisible());
  await page.click("#send");
  assert(await page.getByRole("radio", {name: "11:30 pm"}).isChecked());
  for (const [time, result] of [
    ["11:15 pm", "5 minutes too early"],
    ["11:45 pm", "25 minutes to board"],
    ["11:30 pm", "10 minutes to board"],
  ]) {
    await page.getByRole("radio", {name: time}).check();
    assert.equal(await page.locator(".buffer span:visible").innerText(), result);
  }
  await page.locator("#steps button").nth(4).click();
  assert.match(await page.locator(".publish").innerText(), /four Fridays/);
  await page.locator("#steps button").nth(2).click();
  assert(await page.locator(".proposal mark").isVisible());
  assert(await page.locator(".schedule").isHidden());
  for (const i of [1, 2, 3, 4, 0]) {
    await page.locator(".tasteList button").nth(i).click();
    assert.equal(
      await page.locator(".specimen").getAttribute("data-look"),
      String(i),
    );
  }
  for (const id of ["formats", "works"]) {
    for (const i of [1, 2, 0])
      await page
        .locator("#" + id + " button")
        .nth(i)
        .click();
  }
  await page.click("#copyTaste");
  assert.match(
    await page.evaluate(() => navigator.clipboard.readText()),
    /--taste paper/,
  );
  const [command, prompt] = await page.locator("#self-host .snippet").all();
  await command.getByRole("button").click();
  await command.getByText("Copied", { exact: true }).first().waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "npx skills add hypo-labs/scena --skill scena-self-host",
  );
  await prompt.getByRole("button").click();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(text, await prompt.locator("code").innerText());
  assert(text.includes("scena-self-host"));
  await page.click("#self-host .sound");
  assert.equal(await page.locator("#install .sound").getAttribute("aria-pressed"), "false");
  await page.click("#install summary");
  for (const [i, suffix] of [" | bash -s -- --with-skill", " | bash"].entries()) {
    await page.locator("#install details button").nth(i).click();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      "curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh" + suffix,
    );
  }
  if (production) {
    assert.equal((await events()).filter(([name]: [string]) => name === "skill_install_copy").length, 2);
  }
  await page.goto("/?example=river#demo");
  await page.locator("#steps button").nth(3).click();
  await page.locator("#demo .level input").press("End");
  assert.equal(await page.locator("#demo .level output").innerText(), "4.0 m");
  await page.goto("/?example=diagram#demo");
  assert.equal(
    await page.locator("#demo .stage").getAttribute("data-kind"),
    "diagram",
  );
  await page.click("#cache button:first-child");
  await page.click("#annotate");
  await page.fill("textarea", "Show the response");
  await page.click(".post");
  assert.match(
    await page.locator(".personal").innerText(),
    /Show the response/,
  );
  const response = await page.goto("/not-found/");
  assert.equal(response?.status(), 404);
  for (const { url } of docs) {
    const markdown = readFileSync("dist" + url + "index.md", "utf8");
    assert.match(markdown, /^# /, url);
  }
  const files = readdirSync("dist", { recursive: true, encoding: "utf8" });
  for (const file of files.filter((f) => f.endsWith(".js"))) {
    const bytes = gzipSync(readFileSync("dist/" + file)).byteLength;
    console.log(file, bytes, "bytes gzip");
    assert(bytes < 24000);
  }
  for (const [url, budget] of [["/", 7000], ["/docs/", 2400]] as const) {
    const html = readFileSync("dist" + url + "index.html", "utf8");
    const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)];
    const entries = scripts.filter(([, src]) => src !== "/umami.js");
    assert.equal(scripts.length - entries.length, production ? 1 : 0, url + " analytics script count");
    assert.equal(entries.length, 1, url + " should load one application script");
    const script = readFileSync("dist" + entries[0][1], "utf8");
    assert.doesNotMatch(script, /\bimport\s*[{'"*]/, "Unexpected JS request");
    assert(gzipSync(script).byteLength <= budget, url + " exceeds its JS budget");
  }
  assert.deepEqual([...issues], []);
  console.log(
    "Verified " +
      routes.length +
      " pages, links, desktop and mobile layout, search, theme, clipboard, demo and 404.",
  );
} finally {
  server.close();
  await browser.close();
}
