import { expect } from "@playwright/test";
import { test } from "../server.js";

declare global {
  interface Window {
    __choirDioTest?: {
      getState(): {
        status: string;
        traceCount: number;
        micDiagnostics?: { workletFramesReceived: number; latestHz: number };
      };
    };
  }
}

// page.route cannot see service-worker fetches, so an active worker would unblock the kernel.
test.use({ serviceWorkers: "block" });

// The source is a Web Audio graph in an isolated page. Never access a physical microphone.
test("live pitch marker", async ({ page }) => {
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

test("the detector stops with the microphone, and the home page starts no sound", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const seen = { contexts: 0, readings: 0 };
    Object.assign(window, { seen });
    const Context = window.AudioContext;
    window.AudioContext = class extends Context {
      constructor(options?: AudioContextOptions) {
        super(options);
        seen.contexts++;
      }
    };
    const Node = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Node {
      constructor(ctx: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(ctx, name, options);
        if (name === "choir-dio-yin") this.port.addEventListener("message", () => seen.readings++);
      }
    };
    navigator.mediaDevices.getUserMedia = async () =>
      new Context().createMediaStreamDestination().stream;
  });
  const seen = () =>
    page.evaluate(
      () => (window as unknown as { seen: { contexts: number; readings: number } }).seen,
    );
  await page.goto("/");
  await expect(page.getByTestId("sunday-song-list")).toBeVisible();
  expect((await seen()).contexts).toBe(0);
  await page.getByTestId("sunday-song-o-come-o-come-emmanuel").click();
  const mic = page.getByTestId("mic-toggle-btn");
  await mic.click();
  await expect.poll(async () => (await seen()).readings).toBeGreaterThan(5);
  await mic.click();
  await page.waitForTimeout(300);
  const { readings } = await seen();
  await page.waitForTimeout(500);
  expect((await seen()).readings).toBe(readings);
});

test("each run is graded alone, and only the finger that holds the song moves it", async ({
  page,
}) => {
  const runs: { phrase_scores: { accuracy_pct?: number }[] }[] = [];
  await page.route("**/api/runs", (route) => {
    runs.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/song/o-come-o-come-emmanuel");
  const canvas = page.getByTestId("pitch-roll-canvas");
  await expect(canvas).toBeVisible();
  type Hooks = {
    emitPitchFrame(frame: object): void;
    simulateRunEnd(): Promise<void>;
    getState(): { currentBeat: number };
  };
  const end = (sing: boolean) =>
    page.evaluate(async (sing) => {
      const app = (window as unknown as { __choirDioTest: Hooks }).__choirDioTest;
      if (sing)
        for (let beat = 0; beat < 8; beat += 0.25) app.emitPitchFrame({ beat, centsDelta: 0 });
      await app.simulateRunEnd();
    }, sing);
  await end(true);
  await expect.poll(() => runs.length).toBe(1);
  await page.keyboard.press("Escape");
  await end(false);
  await expect.poll(() => runs.length).toBe(2);
  expect(runs[1]?.phrase_scores).not.toEqual(runs[0]?.phrase_scores);
  await page.keyboard.press("Escape");

  const beat = () =>
    page.evaluate(
      () => (window as unknown as { __choirDioTest: Hooks }).__choirDioTest.getState().currentBeat,
    );
  const box = await canvas.boundingBox();
  if (!box) throw new Error("No pitch view");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const before = await beat();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.evaluate(() => {
    const other = { pointerId: 99, clientX: 10, clientY: 10, bubbles: true };
    document.body.dispatchEvent(new PointerEvent("pointermove", other));
    document.body.dispatchEvent(new PointerEvent("pointerup", other));
  });
  expect(await beat()).toBe(before);
  await page.mouse.move(x - 120, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(beat).toBeGreaterThan(before);
});
