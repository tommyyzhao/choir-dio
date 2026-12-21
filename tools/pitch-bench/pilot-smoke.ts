// Isolated browser profile. Substitute a synthetic stream before application code runs.
// No browser microphone permissions, hardware input or audible output.
import { chromium, expect } from "@playwright/test";
import { servePilot } from "./pilot-server";

const server = await servePilot(0);
const browser = await chromium.launch({ args: ["--mute-audio"] });
try {
  const page = await browser.newPage({ viewport: { width: 375, height: 760 } });
  const failures: string[] = [];
  page.on("pageerror", (e) => failures.push(e.message));
  await page.addInitScript(() => {
    const streams: MediaStream[] = [];
    Object.defineProperty(window, "testStreams", { value: streams });
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext();
      const tone = ctx.createOscillator(),
        sink = ctx.createMediaStreamDestination();
      tone.frequency.value = 220;
      tone.connect(sink);
      tone.start();
      await ctx.resume();
      streams.push(sink.stream);
      return sink.stream;
    };
  });
  await page.goto(server.url.href);
  const action = page.locator("#action");
  const idle = () => expect(action).toBeEnabled({ timeout: 15000 });
  await action.click();
  await page.locator("#stop").click();
  await idle();
  await expect(page.locator("#notice")).toContainText("discarded");
  for (let i = 0; i < 5; i++) {
    if (i === 4) {
      await page.reload();
      await expect(action).toBeHidden();
      await expect(page.locator("#cue")).toContainText("Return");
      await page.addInitScript(() => {
        const real = Date.now;
        Date.now = () => real() + 86401000;
      });
      await page.reload();
    }
    if (i < 3) {
      await expect(action).toContainText("Listen");
      await action.click();
      await idle();
    }
    await expect(action).toContainText("microphone");
    await action.click();
    await expect(page.locator("#beats .on")).toHaveCount(1, { timeout: 9000 });
    if (i === 1 || i === 2) await expect(page.locator("#dot")).toBeVisible();
    else await expect(page.locator("#meter")).toBeHidden();
    await expect(page.locator("#stop")).toBeHidden({ timeout: 9000 });
    expect(
      await page.evaluate(() =>
        (window as unknown as { testStreams: MediaStream[] }).testStreams.every((s) => !s.active),
      ),
    ).toBe(true);
    await expect(page.locator("#notice")).toBeEmpty();
    console.log("Completed take", i + 1);
  }
  await expect(page.locator("#results tr")).toHaveCount(4);
  await expect(page.locator("#results")).toContainText("33%");
  await expect(page.locator("#hint")).toContainText("0.0 percentage points");
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  page.on("dialog", (d) => d.accept());
  await page.locator("#clear").click();
  await expect(action).toHaveText("Listen to the melody");
  expect(failures).toEqual([]);
} finally {
  await browser.close();
  server.stop(true);
}
