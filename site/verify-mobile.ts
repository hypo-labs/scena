import { strict as assert } from "node:assert";
import type { Browser } from "playwright";

export async function verifyMobile(browser: Browser, baseURL: string) {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  try {
    await page.goto("/");
    await page.tap("#menu");
    await page.tap('nav a[href="#canvas"]');
    assert.equal(await page.locator("#team-film, #examples").count(), 0);
    const video = page.locator("#canvas .checkout-film");
    assert(await video.evaluate((el: HTMLVideoElement) => el.controls && el.paused));
    if (await video.evaluate((v: HTMLVideoElement) => v.canPlayType('video/mp4; codecs="avc1.64002A"'))) {
      await video.evaluate((el: HTMLVideoElement) => el.play());
      await video.evaluate((el: HTMLVideoElement) => { el.currentTime = el.duration / 2; });
      await page.waitForFunction(() => {
        const el = document.querySelector<HTMLVideoElement>(".checkout-film")!;
        return !el.seeking && el.currentTime >= el.duration / 2;
      });
      await video.evaluate((el: HTMLVideoElement) => el.pause());
    }
    await page.tap("#menu");
    await page.tap('nav a[href="#product"]');
    await page.waitForURL("**/#product");
    assert(await page.locator(".review-example").isHidden());
    assert.equal(await page.locator("#install .direct").getAttribute("href"), "/assets/quick-start.mp4");
    await page.tap("#quick-play");
    const guide = page.locator("#quickstart");
    assert(await guide.evaluate((el: HTMLVideoElement) => el.controls));
    if (await guide.evaluate((el: HTMLVideoElement) => el.canPlayType('video/mp4; codecs="avc1.640020, mp4a.40.2"'))) {
      await page.waitForFunction(() => document.querySelector<HTMLVideoElement>("#quickstart")!.currentTime > 0);
    }
    await page.goto("/?example=proposal#demo");
    await page.tap("#send");
    await page.getByRole("radio", { name: "11:15 pm" }).tap();
    assert.match(await page.locator(".buffer").innerText(), /too early/);
    await page.tap("#annotate");
    await page.fill(".draft textarea", "Try a later train");
    await page.tap(".post");
    assert.match(await page.locator(".personal").innerText(), /later train/);
    await page.tap(".dismiss");
    await page.tap("#threads");
    assert(await page.locator(".personal").isVisible());
    await page.tap("#fold");
    assert(await page.locator("#threads").isHidden());
    await page.tap("#fold");

    await page.tap("#expand");
    await page.waitForSelector("#demo:is(:fullscreen,.wide)");
    await page.setViewportSize({ width: 844, height: 390 });
    await page
      .locator("#demo")
      .evaluate((demo) => (demo.scrollTop = demo.scrollHeight));
    assert(
      await page
        .locator("#expand")
        .evaluate((button) => button.getBoundingClientRect().top >= 0),
    );
    await page.tap("#expand");
    await page.waitForSelector("#demo:is(:fullscreen,.wide)", {
      state: "detached",
    });

    // Tap the actual buttons. A programmatic click won't catch an overlay.
    const formats = page.locator("#formats button");
    const steps = page.locator("#steps button");
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
      [1024, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await formats.nth(1).tap();
      await steps.nth(2).tap();
      await page.locator("#demo .hops button").last().tap();
      await steps.nth(4).tap();
      await page.locator("#cache button").first().tap();
      assert.match(
        await page.locator("#demo .routeFoot p").innerText(),
        /no fresh copy/,
      );
      await formats.nth(2).tap();
      await steps.nth(3).tap();
      await page.locator("#revision button").last().tap();
      assert.match(
        await page.locator("#demo .essay mark").innerText(),
        /shutter/,
      );
      await steps.nth(4).tap();
      await page.locator("#revision button").first().tap();
      assert.match(
        await page.locator("#demo .essay mark").innerText(),
        /different/,
      );
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
    }
    await page.goto("/");
    await page.setViewportSize({ width: 320, height: 568 });
    await page.tap("#copySetup");
    await page.locator("#install .copied").waitFor();
    await page.tap('.hero a[href="#self-host"]');
    await page.waitForURL("**/#self-host");
    await page.tap("#self-host .sound");
    await page.tap("#install summary");
    for (const row of await page.locator(".snippet").all()) {
      await row.getByRole("button").tap();
      await row.locator(".copied").waitFor();
      assert(await row.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goto("/docs/deploy/");
    await page.tap(".hosting-callout");
    await page.waitForURL("**/examples/self-hosting/");
    await page.tap("#laptop");
    assert.match(await page.locator(".result").innerText(), /stays open/);
    await page.tap("#server");
    assert.equal(await page.locator("#access").innerText(), "Offline");
    await page.setViewportSize({ width: 320, height: 568 });
    await page.getByRole("button", { name: "Private IP" }).tap();
    assert.match(await page.locator("#recipe code").innerText(), /--accept-full-access/);
    assert(await page.isVisible("#private-steps"));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole("button", { name: "Fly.io" }).tap();
    assert.equal(await page.locator("#recipe code").innerText(), "scena hosted setup");
    assert(await page.isVisible("#authenticated-steps"));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/docs/");
    await page.tap(".outline summary");
    await page.tap('.outline a[href="#why-scena"]');
    await page.waitForURL("**/docs/#why-scena");
    await page.tap("#search");
    await page.fill("dialog input", "self-hosting");
    await page.locator("dialog a").first().tap();
    await page.waitForURL("**/docs/deploy/");
    await page.tap(".chapters summary");
    await page.tap('.chapters a[href="/docs/install/"]');
    await page.waitForURL("**/docs/install/");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
