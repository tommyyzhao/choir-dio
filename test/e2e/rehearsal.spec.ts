import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { test } from "../server.js";

const SONG = "o-come-o-come-emmanuel";

// The page's own door for tests, see `tests` in src/web/host.ts.
// biome-ignore lint/suspicious/noExplicitAny: read as plain JSON
const state = (page: Page): Promise<any> =>
  // biome-ignore lint/suspicious/noExplicitAny: a global of the page
  page.evaluate(() => (window as any).__choirDioTest.getState());

async function fits(page: Page): Promise<void> {
  for (const [width, height] of [
    [844, 390],
    [1280, 800],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide, `${width} px wide`).toBeLessThanOrEqual(width);
  }
}

/** How many colours the pitch view shows. */
const colours = (page: Page) =>
  page.getByTestId("pitch-roll-canvas").evaluate((el) => {
    const c = el as HTMLCanvasElement;
    const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
    const seen = new Set<string>();
    for (let i = 0; i < data.length; i += 4 * 97)
      if (data[i + 3]) seen.add(`${data[i]} ${data[i + 1]}`);
    return seen.size;
  });

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // One test takes the network away; the browser says so.
  const wanted = (text: string) => !text.includes("net::ERR_FAILED");
  page.on("console", (m) => m.type() === "error" && wanted(m.text()) && errors.push(m.text()));
  page.on("response", (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
  page.on("close", () => expect(errors).toEqual([]));
  // Counts requests for the microphone, which like Safari has not been allowed yet.
  await page.addInitScript(() => {
    const asked = { count: 0 };
    Object.assign(window, { asked });
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (what) => {
      asked.count++;
      return real(what);
    };
    navigator.permissions.query = async () => ({ state: "prompt" }) as PermissionStatus;
  });
});

test("the home page: tone, the choir's week, pictures, search", async ({ page }) => {
  const look = () => page.evaluate(() => ({ ...document.documentElement.dataset }));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  expect(await look()).toMatchObject({ style: "cathedral-glass", tone: "dark" });
  await page.emulateMedia({ colorScheme: "light" });
  await page.reload();
  const card = page.getByTestId(`sunday-song-${SONG}`);
  await expect(card).toBeVisible();
  await expect(page).toHaveTitle("Choirdio");
  for (const tone of ["dark", "light"]) {
    await page.getByTestId("theme-tone-toggle").click();
    expect(await look()).toMatchObject({ tone });
  }

  const pulse = page.getByTestId("community-pulse");
  await expect(pulse).toHaveAccessibleName(/Soprano.*Alto.*Tenor.*Bass/);
  await pulse.click();
  await expect(page.getByTestId("community-pulse-popover")).toContainText("Soprano");
  await fits(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("community-pulse-popover")).toHaveCount(0);

  for (const part of ["Bass", "Soprano"]) {
    await page.getByTestId(`home-preferred-part-${part}`).click();
    await expect(card.locator(`[data-testid="sheet-thumb-${SONG}-${part}"] svg`)).toBeVisible();
  }

  // The glow must not be drawn again when a phone hides its toolbar.
  const glow = () =>
    page
      .locator("canvas.acoustic-aura-layer")
      .evaluate((c) => [c.clientWidth, (c as HTMLCanvasElement).height]);
  const before = await glow();
  await page.setViewportSize({ width: 390, height: 790 });
  expect((await glow())[1]).toBe(before[1]);

  // Sunday's songs are listed once, but a search finds them too.
  const found = (slug: string) => page.getByTestId(`archive-song-${slug}`);
  const search = page.getByTestId("archive-search-input");
  // Smaller letters make iPhones zoom in.
  expect(
    await search.evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
  ).toBeGreaterThanOrEqual(16);
  await expect(found("if-ye-love-me")).toHaveCount(0);
  await search.fill("love tallis");
  await expect(found("if-ye-love-me")).toBeVisible();
  await expect(found("old-hundredth")).toHaveCount(0);
  await search.fill("zebra");
  await expect(page.getByText("No matches")).toBeVisible();
  await search.fill("");
  await expect(found("if-ye-love-me")).toHaveCount(0);
});

test("a rehearsal: voices, views, verses, another song", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId(`sunday-song-${SONG}`).locator("button.song-card-main").click();
  await expect(page).toHaveURL(`/song/${SONG}`);
  const canvas = page.getByTestId("pitch-roll-canvas");
  const sheet = page.getByTestId("sheet-music-stage");
  const play = page.getByTestId("play-pause-btn");
  const words = (verse: number) => sheet.locator(`[data-verse="${verse}"] text`);
  await expect(sheet.locator("svg.sheet-stage-svg")).toBeVisible();
  await expect(canvas).toBeVisible();
  await fits(page);

  // Only Play asks for the microphone.
  const asked = () =>
    page.evaluate(() => (window as unknown as { asked: { count: number } }).asked.count);
  expect(await asked()).toBe(0);
  await play.click();
  await expect.poll(asked).toBeGreaterThan(0);
  await expect(play).toHaveAccessibleName("Pause");
  // One click each, while the song plays.
  for (const [control, field, value] of [
    ["my-part-Tenor", "myPart", "Tenor"],
    ["scaffold-off", "scaffoldMode", "off"],
    ["scaffold-blend", "scaffoldMode", "blend"],
    ["scaffold-solo", "scaffoldMode", "solo"],
    ["my-part-Soprano", "myPart", "Soprano"],
    ["scaffold-lead", "scaffoldMode", "lead"],
  ] as const) {
    await page.getByTestId(control).click();
    await expect(page.getByTestId(control)).toHaveAttribute("aria-pressed", "true");
    expect((await state(page))[field]).toBe(value);
    await expect(play).toHaveAccessibleName("Pause");
  }
  await play.click();

  // A phone shows the verse being sung, the full sheet all of them.
  await expect(page.getByTestId("stage-verse-badge")).toHaveText("V1");
  expect(await words(1).count()).toBeGreaterThan(0);
  expect(await words(2).count()).toBe(0);
  await page.getByTestId("view-mode-sheet").click();
  await expect(canvas).toBeHidden();
  for (const verse of [2, 1]) {
    const box = await words(verse).nth(2).boundingBox();
    if (!box) throw new Error(`verse ${verse} is not on the page`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId("stage-verse-badge")).toHaveText(`V${verse}`);
    expect((await state(page)).currentBeat).toBeGreaterThan(0);
  }
  await page.getByTestId("view-mode-pitch").click();
  await expect(sheet).toHaveCount(0);
  await page.getByTestId("view-mode-split").click();
  await expect(sheet).toBeVisible();
  await expect(canvas).toBeVisible();

  // Another song and back.
  for (const slug of ["old-hundredth", SONG]) {
    await page.getByTestId("song-switcher").click();
    await page.getByTestId(`song-picker-tile-${slug}`).click();
    await expect(page).toHaveURL(`/song/${slug}`);
    await expect(page.getByTestId("song-picker-modal")).toHaveCount(0);
  }
});

test("settings, and playing by keyboard", async ({ page }) => {
  await page.goto(`/song/${SONG}`);
  const play = page.getByTestId("play-pause-btn");
  const verse2 = page.getByTestId("sheet-music-stage").locator('[data-verse="2"] text');
  await page.getByTestId("settings-trigger").click();
  const settings = page.getByTestId("settings-popover");
  const dial = settings.getByTestId("bpm-dial");
  const bpm = settings.getByTestId("settings-bpm-value");
  await dial.focus();
  await page.keyboard.press("End");
  await expect(bpm).toHaveText("2000 BPM");
  await page.keyboard.press("Home");
  await expect(bpm).toHaveText("0 BPM");
  const ring = await dial.boundingBox();
  if (!ring) throw new Error("no dial");
  const at = (turn: number) =>
    [
      ring.x + ring.width * (0.5 + 0.36 * Math.sin(turn * 2 * Math.PI)),
      ring.y + ring.height / 2 - ring.width * 0.36 * Math.cos(turn * 2 * Math.PI),
    ] as const;
  await page.mouse.move(...at(0));
  await page.mouse.down();
  for (let turn = 1; turn <= 12; turn++) await page.mouse.move(...at(turn / 12));
  await page.mouse.up();
  expect(Number(await dial.getAttribute("aria-valuenow"))).toBeGreaterThan(20);
  await bpm.click();
  await settings.getByTestId("bpm-input").fill("78");
  await page.keyboard.press("Enter");
  await expect(bpm).toHaveText("78 BPM");
  await settings.getByTestId("verse-btn-2").click();
  await expect(settings.getByRole("button", { name: "Refrain" })).toBeVisible();
  await settings.getByRole("button", { name: "Church organ" }).click();
  await settings.getByRole("switch", { name: "Count-in" }).uncheck();
  await settings.getByRole("switch", { name: "Repeat song" }).check();
  expect((await state(page)).loopSong).toBe(true);
  await settings.getByRole("switch", { name: "Repeat song" }).uncheck();
  await settings.getByRole("switch", { name: "Show all voices" }).check();
  await settings.getByRole("button", { name: "Close settings" }).click();
  await expect(settings).toHaveCount(0);
  await expect(page.getByTestId("bpm-display")).toContainText("78 BPM");
  expect(await verse2.count()).toBeGreaterThan(0);
  expect(await state(page)).toMatchObject({
    ...{ timbre: "organ", effectiveBpm: 78, activeVerseNumber: 2 },
    ...{ countInEnabled: false, zoomMode: "full-satb", loop: null },
  });

  // The space bar plays and pauses, whatever button was clicked last.
  const loop = page.getByTestId("phrase-loop-btn");
  await page.getByTestId("starting-pitch-btn").click();
  await play.click();
  await expect.poll(async () => (await state(page)).currentBeat).toBeGreaterThan(0);
  await loop.click();
  expect((await state(page)).loop).not.toBeNull();
  await page.keyboard.press("Space");
  await expect(play).toHaveAccessibleName("Play");
  await expect(loop).toHaveAttribute("aria-pressed", "true");
  await loop.click();
  expect(await state(page)).toMatchObject({ status: "paused", loop: null });
  await page.getByTestId("restart-btn").click();
  expect((await state(page)).currentBeat).toBe(0);
  expect(await colours(page)).toBeGreaterThan(2);
});

test("a graded run, remembered without an account", async ({ page }) => {
  await page.goto(`/song/${SONG}`);
  await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
  await page.evaluate(() => {
    // biome-ignore lint/suspicious/noExplicitAny: a global of the page
    const app = (window as any).__choirDioTest;
    app.seekBeat(3);
    for (const [beat, centsDelta] of [
      [1.2, 6],
      [1.8, 55],
      [2.4, 115],
      [2.9, null],
    ]) {
      app.emitPitchFrame({ beat, targetMidi: 71, centsDelta, confidence: 0.9 });
    }
  });
  expect((await state(page)).traceCount).toBeGreaterThanOrEqual(4);
  await page.evaluate(() => {
    const sung = (beat: number, midi: number, off: number, phrase: number) => ({
      ...{ beat, midi_target: midi, detected_hz: 440 * 2 ** ((midi + off - 69) / 12) },
      ...{
        confidence: 0.95,
        phrase_index: phrase,
        ms_since_note_onset: 200,
        is_bleed_uncertain: false,
      },
    });
    // biome-ignore lint/suspicious/noExplicitAny: a global of the page
    return (window as any).__choirDioTest.simulateRunEnd([
      ...[sung(1.5, 67, 0.05, 0), sung(2.5, 67, 0.05, 0)],
      ...[sung(13.5, 69, 1.4, 1), sung(14.5, 69, 1.4, 1)],
    ]);
  });
  await expect(page.getByTestId("recap-accuracy")).toContainText("%");
  await expect(page.getByTestId("phrase-heatmap")).toBeVisible();
  await page.getByTestId("practice-weakest-btn").click();
  await expect(page.getByTestId("recap-sheet")).toHaveCount(0);
  expect((await state(page)).loop.phraseIndex).toBe(1);
  await page.getByTestId("back-home-btn").click();
  await page.reload();
  await expect(page.getByTestId(`sunday-song-${SONG}`).locator(".best-badge")).toBeVisible();
  expect(await page.evaluate(() => localStorage.choir_dio_anon_client_id)).toBeTruthy();
});

test("opens again without a network, songs seen before too", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByTestId(`sheet-thumb-${SONG}-Soprano`).locator("svg")).toBeVisible();
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    while (!navigator.serviceWorker.controller) await new Promise((r) => setTimeout(r, 50));
  });
  // Every request fails, those of the service worker too.
  await context.route("**", (route) => route.abort());
  await context.setOffline(true);
  await page.goto(`/song/${SONG}`);
  await expect(page.locator("svg.sheet-stage-svg")).toBeVisible();
  await page.goto("/");
  await expect(page.getByTestId(`sunday-song-${SONG}`)).toBeVisible();
  // Corrected since, but only the older one is here.
  await page.evaluate(async (song) => {
    const kept = await caches.open("choir-dio-songs-v1");
    const answer = await kept.match(`/api/songs/${song}`, { ignoreSearch: true });
    await kept.delete(`/api/songs/${song}`, { ignoreSearch: true });
    await kept.put(`/api/songs/${song}?v=0`, answer as Response);
  }, SONG);
  await page.reload();
  await page.getByTestId(`sunday-song-${SONG}`).locator("button.song-card-main").click();
  await expect(page.locator("svg.sheet-stage-svg")).toBeVisible();
});

test("a full cache keeps the last offline score when a correction arrives", async ({ page }) => {
  await page.addInitScript((song) => {
    const put = Cache.prototype.put;
    Cache.prototype.put = async function (request, response) {
      if (String(request).includes(`/api/songs/${song}?v=`)) {
        Object.assign(window, { refused: true });
        throw new DOMException("Full", "QuotaExceededError");
      }
      return put.call(this, request, response);
    };
  }, SONG);
  await page.route("**/seed", (route) =>
    route.fulfill({ contentType: "text/html", body: '<link rel="icon" href="data:," />' }),
  );
  await page.goto("/seed");
  await page.evaluate(async (song) => {
    const cache = await caches.open("choir-dio-songs-v1");
    const score = await fetch(`/api/songs/${song}`);
    await cache.put(new Request(`/api/songs/${song}?v=0`), score);
  }, SONG);
  await page.goto("/");
  await expect(page.getByTestId(`sheet-thumb-${SONG}-Soprano`).locator("svg")).toBeVisible();
  await page.waitForFunction(() => "refused" in window);
  expect(
    await page.evaluate(async (song) => {
      const cache = await caches.open("choir-dio-songs-v1");
      return !!(await cache.match(`/api/songs/${song}?v=0`));
    }, SONG),
  ).toBe(true);
});

test("the list does not move when the previews arrive", async ({ page }) => {
  let show = () => {};
  const wait = new Promise<void>((done) => {
    show = done;
  });
  await page.route("**/api/songs/*", (route) => wait.then(() => route.continue()));
  await page.goto("/");
  const list = page.getByTestId("sunday-song-list");
  await expect(list.locator(".sheet-thumb-loading").first()).toBeVisible();
  // To the pixel: the page may still be fading in.
  const height = async () => Math.round((await list.boundingBox())?.height ?? 0);
  const before = await height();
  show();
  await expect(list.locator("svg.sheet-thumb-svg").last()).toBeVisible();
  await expect(list.locator(".sheet-thumb-loading")).toHaveCount(0);
  expect(await height()).toBe(before);
});

test("a corrected song reaches a singer who kept the old one", async ({ page, request }) => {
  const score = JSON.parse(readFileSync("fixtures/old-hundredth.json", "utf8"));
  const publish = async (title: string) => {
    const songs = [{ role: "Hymn", score: { ...score, title } }];
    const set = { service_slug: "old", service_label: "Old", service_date: "2020-01-05", songs };
    const headers = { authorization: "Bearer local" };
    expect((await request.post("/api/admin/publish", { data: set, headers })).ok()).toBe(true);
  };
  await page.goto("/song/old-hundredth");
  await expect(page.locator("svg.sheet-stage-svg")).toBeVisible();
  await publish("Corrected once");
  await page.reload();
  await expect(page.getByTestId("song-switcher")).toContainText("Corrected once");
  await page.goto("/");
  await expect(page.getByText("Corrected once")).toBeVisible();
  await publish("Corrected twice");
  await page.reload();
  await expect(page.getByText("Corrected twice")).toBeVisible();
  await page.getByTestId("sunday-song-old-hundredth").locator("button.song-card-main").click();
  await expect(page.getByTestId("song-switcher")).toContainText("Corrected twice");
});
