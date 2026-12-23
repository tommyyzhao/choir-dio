import { expect, test } from "@playwright/test";

// page.route cannot see service-worker fetches, so an active worker would unblock the kernel.
test.use({ serviceWorkers: "block" });

// The source is a Web Audio graph in an isolated page. Never access a physical microphone.
for (const fallback of [false, true]) {
  test(`live pitch marker with ${fallback ? "blocked WASM" : "SIMD"}`, async ({ page }) => {
    if (fallback) await page.route("**/yin-*.wasm", (route) => route.fulfill({ status: 404 }));
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext(),
          tone = ctx.createOscillator(),
          gain = ctx.createGain();
        const sink = ctx.createMediaStreamDestination();
        tone.frequency.value = 220;
        gain.gain.value = 0.12;
        tone.connect(gain).connect(sink);
        tone.start();
        await ctx.resume();
        return sink.stream;
      };
    });
    await page.goto("/song/o-come-o-come-emmanuel");
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
    const marker = page.locator(".pitch-marker");
    await expect(marker).toBeHidden();
    await page.getByTestId("play-pause-btn").click();
    await expect
      .poll(async () =>
        page.evaluate(
          () => window.__choirDioTest?.getState().micDiagnostics?.workletFramesReceived ?? 0,
        ),
      )
      .toBeGreaterThan(40);
    const diag = await page.evaluate(() => window.__choirDioTest?.getState().micDiagnostics);
    expect(diag?.usingSimd).toBe(!fallback);
    expect(diag?.usingAnalyserFallback).toBe(false);
    expect(diag?.latestHz).toBeCloseTo(220, 1);
    await expect(marker).toBeVisible();
    await expect(marker).toHaveCSS("opacity", "1");
    const position = await marker.evaluate((el) => {
      const box = el.getBoundingClientRect(),
        parent = el.parentElement?.getBoundingClientRect();
      return (
        parent && {
          x: (box.left + box.width / 2 - parent.left) / parent.width,
          y: (box.top + box.height / 2 - parent.top) / parent.height,
        }
      );
    });
    expect(position?.x).toBeCloseTo(0.28, 2);
    expect(position?.y).toBeGreaterThan(0);
    expect(position?.y).toBeLessThan(1);
    await expect
      .poll(() => page.evaluate(() => window.__choirDioTest?.getState().traceCount ?? 0))
      .toBeGreaterThan(2);
    await page.getByTestId("mic-toggle-btn").click();
    await expect(marker).toBeHidden();
    await page.getByTestId("play-pause-btn").click();
  });
}

test("says so when the sound cannot load, and plays on the next try", async ({ page }) => {
  let blocked = true;
  await page.route("**/mixer-*.wasm", (route) =>
    blocked ? route.fulfill({ status: 503 }) : route.continue(),
  );
  await page.goto("/song/o-come-o-come-emmanuel");
  await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
  await page.getByTestId("play-pause-btn").click();
  await expect(page.getByText("Sound could not start")).toBeVisible();
  blocked = false;
  await page.getByTestId("play-pause-btn").click();
  await expect
    .poll(() => page.evaluate(() => window.__choirDioTest?.getState().status))
    .toBe("playing");
});
