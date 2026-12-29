// Run after building the site. Deployments serve the checked-in PNG without
// needing a browser or drawing the home page during the Astro build.
import { once } from "node:events";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { serve } from "./serve.ts";

const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH ||
    (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined),
});
const server = serve(0);
try {
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing preview port");
  const page = await browser.newPage({ reducedMotion: "reduce" });
  await page.goto(`http://127.0.0.1:${address.port}/show-hn/`);
  const image = await page.evaluate(async () => {
    const logo = document.querySelector<HTMLImageElement>("header img")!;
    await logo.decode();
    // Use the finished dashboard from the real OpenCode and Codex session.
    const video = document.querySelector<HTMLVideoElement>("#show-hn")!;
    if (video.error) throw new Error(video.error.message);
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(video.error);
      video.currentTime = 55;
    });
    const font = new FontFace("Instrument Sans", 'url("/assets/instrument-sans.woff2")', { weight: "600" });
    document.fonts.add(await font.load());
    const card = document.createElement("canvas");
    card.width = 1200;
    card.height = 630;
    const ctx = card.getContext("2d")!;
    ctx.fillStyle = "#f7efe2";
    ctx.fillRect(0, 0, card.width, card.height);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(logo, 54, 34, 260, 43);
    ctx.fillStyle = "#593628";
    ctx.font = '600 43px "Instrument Sans"';
    ctx.textAlign = "right";
    ctx.fillText("From sketch to interactive HTML", 1146, 70);
    // Crop out the app header, toolbar and video captions.
    ctx.drawImage(video, 0, 151, 1440, 624, 0, 110, 1200, 520);
    return card.toDataURL().split(",")[1];
  });
  await writeFile("public/assets/scena.png", Buffer.from(image, "base64"));
} finally {
  server.close();
  await browser.close();
}
