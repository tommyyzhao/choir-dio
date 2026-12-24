import { expect, type Page, test } from "@playwright/test";

interface ViewportSpec {
  name: string;
  width: number;
  height: number;
}

const VIEWPORTS: readonly ViewportSpec[] = [
  { name: "mobile-portrait", width: 390, height: 844 },
  { name: "mobile-landscape", width: 844, height: 390 },
  { name: "desktop", width: 1280, height: 800 },
];

interface StageHookSnapshot {
  slug: string;
  currentBeat: number;
  status: string;
  myPart: string;
  scaffoldMode: string;
  activeVerseNumber: number;
  activePhraseIndex: number;
  loop: { startBeat: number; endBeat: number; phraseIndex: number | null } | null;
  loopSong: boolean;
  timbre: string;
  tempoScale: number;
  effectiveBpm: number;
  countInEnabled: boolean;
  zoomMode: string;
  micEnabled: boolean;
  traceCount: number;
  recapOpen: boolean;
  bleedHintVisible: boolean;
}

interface ChoirDioWindowHook {
  emitPitchFrame: (frame: {
    beat?: number;
    detectedHz?: number | null;
    targetMidi?: number;
    centsDelta?: number | null;
    confidence?: number;
    isBleedUncertain?: boolean;
    phraseIndex?: number | null;
  }) => unknown;
  simulateRunEnd: (
    samples?: Array<{
      beat: number;
      midi_target: number;
      detected_hz: number | null;
      confidence: number;
      phrase_index: number;
      ms_since_note_onset: number;
      is_bleed_uncertain: boolean;
    }>,
  ) => Promise<unknown>;
  seekBeat: (beat: number) => void;
  getState: () => StageHookSnapshot;
}

type HookedWindow = Omit<Window, "__choirDioTest"> & { __choirDioTest?: ChoirDioWindowHook };

function midiToHz(midi: number): number {
  return 440 * 2 ** ((midi - 69) / 12);
}

async function readStageHookState(page: Page): Promise<StageHookSnapshot | undefined> {
  return page.evaluate(() => (window as HookedWindow).__choirDioTest?.getState());
}

async function assertZeroHorizontalOverflow(page: Page, contextLabel: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `${contextLabel}: scrollWidth (${metrics.scrollWidth}) exceeded innerWidth (${metrics.innerWidth})`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

async function assertCanvasNonEmpty(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="pitch-roll-canvas"]');
    if (!canvas) return { found: false, width: 0, height: 0, distinctColors: 0 };
    const ctx = canvas.getContext("2d");
    if (!ctx || canvas.width === 0 || canvas.height === 0) {
      return { found: true, width: canvas.width, height: canvas.height, distinctColors: 0 };
    }
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const seen = new Set<number>();
    const totalPixels = width * height;
    const step = Math.max(1, Math.floor(totalPixels / 4000));
    for (let px = 0; px < totalPixels; px += step) {
      const idx = px * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      const a = data[idx + 3] ?? 0;
      if (a > 0) {
        seen.add(((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2));
      }
      if (seen.size >= 8) break;
    }
    return {
      found: true,
      width: canvas.width,
      height: canvas.height,
      distinctColors: seen.size,
    };
  });

  expect(result.found).toBe(true);
  expect(result.width).toBeGreaterThan(0);
  expect(result.height).toBeGreaterThan(0);
  expect(result.distinctColors).toBeGreaterThan(2);
}

test.describe("choir-dio E2E rehearsal smoke", () => {
  test("Home, Stage rehearsal, custom song picker, BPM slider, multi-verse sheet, system theme, and anonymous persistence", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => {
      errors.push(`pageerror: ${err.message}`);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(`console.error: ${msg.text()}`);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500) {
        errors.push(`http ${res.status()} on ${res.url()}`);
      }
    });

    // Spy on getUserMedia with Safari-style "prompt" mic permission so we verify zero unsolicited prompts.
    await page.addInitScript(() => {
      const w = window as unknown as { __getUserMediaCalls?: number };
      w.__getUserMediaCalls = 0;
      const md = navigator.mediaDevices;
      if (md && typeof md.getUserMedia === "function") {
        const orig = md.getUserMedia.bind(md);
        md.getUserMedia = (constraints) => {
          w.__getUserMediaCalls = (w.__getUserMediaCalls ?? 0) + 1;
          return orig(constraints);
        };
      }
      if (navigator.permissions && typeof navigator.permissions.query === "function") {
        const origQuery = navigator.permissions.query.bind(navigator.permissions);
        navigator.permissions.query = (desc) => {
          if (desc && (desc as { name?: string }).name === "microphone") {
            return Promise.resolve({ state: "prompt" } as PermissionStatus);
          }
          return origQuery(desc);
        };
      }
    });

    // 0. Verify system dark preference defaults to Canonical Dark (cathedral-glass) when unset
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const systemDarkState = await page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      tone: document.documentElement.dataset.tone,
    }));
    expect(systemDarkState).toEqual({ style: "cathedral-glass", tone: "dark" });

    // Switch emulated OS preference back to light with no stored override -> Sunlit Stained Glass
    await page.emulateMedia({ colorScheme: "light" });
    await page.reload();

    // 1. Home view across Portrait, Landscape, and Desktop
    await expect(page).toHaveTitle("Choirdio");
    await expect(page.locator("h1.brand-title")).toHaveText("Choirdio");
    await expect(page.getByTestId("design-contest-link")).toHaveCount(0);
    await expect(page.getByTestId("auth-trigger")).toHaveCount(0);
    await expect(page.getByText("Sign In")).toHaveCount(0);
    await expect(page.getByText("Four-Part Harmony")).toHaveCount(0);
    await expect(page.getByText("Los Altos")).toHaveCount(0);

    await expect(page.locator("#this-sunday-heading")).toContainText("This Sunday");
    await expect(page.getByTestId("sunday-song-list")).toBeVisible();
    await expect(page.getByTestId("sunday-song-o-come-o-come-emmanuel")).toBeVisible();
    await expect(page.getByTestId("brand-logo")).toBeVisible();
    await expect(page.getByTestId("brand-logo")).toHaveAttribute(
      "src",
      "/brand/saint-pauls-cross.png",
    );
    const logoLoaded = await page
      .getByTestId("brand-logo")
      .evaluate((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0);
    expect(logoLoaded).toBe(true);

    // Inline visual pulse strip expands cleanly into per-section popover on tap/click with zero overflow
    const pulseEl = page.getByTestId("community-pulse");
    await expect(pulseEl).toBeVisible();
    await expect(pulseEl.locator(".pulse-dot-item")).toHaveCount(4);
    const pulseAria = await pulseEl.getAttribute("aria-label");
    expect(pulseAria).toContain("Soprano");
    expect(pulseAria).toContain("Alto");
    expect(pulseAria).toContain("Tenor");
    expect(pulseAria).toContain("Bass");

    const githubLink = page.getByTestId("github-repo-link");
    await expect(githubLink).toBeVisible();
    await expect(githubLink).toHaveAttribute("href", "https://github.com/tommyyzhao/choir-dio");

    await pulseEl.click();
    const pulsePopover = page.getByTestId("community-pulse-popover");
    await expect(pulsePopover).toBeVisible();
    await expect(pulsePopover).not.toContainText("Choir Practice Pulse");
    await expect(pulsePopover).toContainText("Soprano");
    await expect(pulsePopover).toContainText("Bass");
    await assertZeroHorizontalOverflow(page, "Home Pulse Popover (390px)");
    await page.keyboard.press("Escape");
    await expect(pulsePopover).toHaveCount(0);

    // Verify dynamic SVG sheet previews switch parts when changing top voice bar
    const sundayCard = page.getByTestId("sunday-song-o-come-o-come-emmanuel");
    await expect(
      sundayCard.locator(
        '[data-testid="sheet-thumb-o-come-o-come-emmanuel-Soprano"] svg.sheet-thumb-svg',
      ),
    ).toBeVisible();
    await page.getByTestId("home-preferred-part-Bass").click();
    await expect(
      sundayCard.locator(
        '[data-testid="sheet-thumb-o-come-o-come-emmanuel-Bass"] svg.sheet-thumb-svg',
      ),
    ).toBeVisible();
    await page.getByTestId("home-preferred-part-Soprano").click();

    // Quick Light/Dark stained-glass toggle in Home nav bar
    await expect(page.getByTestId("theme-tone-toggle")).toBeVisible();
    const initialToneState = await page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      tone: document.documentElement.dataset.tone,
    }));
    expect(initialToneState).toEqual({ style: "stained-sunlight", tone: "light" });
    await page.getByTestId("theme-tone-toggle").click();
    const darkToneState = await page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      tone: document.documentElement.dataset.tone,
    }));
    expect(darkToneState).toEqual({ style: "cathedral-glass", tone: "dark" });
    await page.getByTestId("theme-tone-toggle").click();
    const restoredLightState = await page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      tone: document.documentElement.dataset.tone,
    }));
    expect(restoredLightState).toEqual({ style: "stained-sunlight", tone: "light" });

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await assertZeroHorizontalOverflow(page, `Home (${vp.name})`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    // Let ResizeObserver settle onto the portrait 390x844 dimensions after the viewport loop.
    await page.evaluate(
      () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
    );

    // Mobile scroll stability: single persistent aura layer never resizes on toolbar-sized height jitter,
    // and search input stays >=16px so iOS Safari never auto-zooms.
    await expect(page.locator(".acoustic-aura-layer")).toHaveCount(1);
    const searchFontSizePx = await page
      .getByTestId("archive-search-input")
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(searchFontSizePx).toBeGreaterThanOrEqual(16);
    const auraBeforeScroll = await page.locator(".acoustic-aura-layer").evaluate((el) => ({
      w: el instanceof HTMLCanvasElement ? el.width : 0,
      h: el instanceof HTMLCanvasElement ? el.height : 0,
    }));
    await page.evaluate(() => window.scrollTo(0, 420));
    await page.setViewportSize({ width: 390, height: 790 });
    const auraAfterToolbarShift = await page.locator(".acoustic-aura-layer").evaluate((el) => ({
      w: el instanceof HTMLCanvasElement ? el.width : 0,
      h: el instanceof HTMLCanvasElement ? el.height : 0,
    }));
    expect(auraAfterToolbarShift).toEqual(auraBeforeScroll);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));

    // Archive deduplicates Sunday songs when unfiltered, and search matches all songs including Sunday
    await expect(page.getByTestId("archive-song-if-ye-love-me")).toHaveCount(0);
    const searchInput = page.getByTestId("archive-search-input");
    await searchInput.fill("Tallis");
    await expect(page.getByTestId("archive-song-if-ye-love-me")).toBeVisible();
    await expect(page.getByTestId("archive-song-old-hundredth")).toHaveCount(0);
    await searchInput.fill("");
    await expect(page.getByTestId("archive-song-if-ye-love-me")).toHaveCount(0);

    // 2. Tap song card into Stage
    await page
      .getByTestId("sunday-song-o-come-o-come-emmanuel")
      .locator("button.song-card-main")
      .click();
    await expect(page).toHaveURL(/\/song\/o-come-o-come-emmanuel/);
    await expect(page.getByTestId("stage-view")).toBeVisible();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
    await expect(page.getByText("Loading score…")).toHaveCount(0);

    await page.waitForFunction(() => Boolean((window as HookedWindow).__choirDioTest));

    // Check zero overflow + canvas sizing across all 3 viewports on Stage
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await assertZeroHorizontalOverflow(page, `Stage (${vp.name})`);
      const box = await page.getByTestId("pitch-roll-canvas").boundingBox();
      expect(box, `Stage canvas missing in ${vp.name}`).not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThan(200);
      expect(box?.height ?? 0).toBeGreaterThan(100);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // 3. Verify tightened Stage chrome: no Voices popup, no My Part Only/All Four Parts sheet toggle,
    // no top verse buttons, tempo shown only when changed, theme and source links on Home only
    await expect(page.getByTestId("voices-popover-btn")).toHaveCount(0);
    await expect(page.getByTestId("sheet-layout-part")).toHaveCount(0);
    await expect(page.getByTestId("sheet-layout-grand")).toHaveCount(0);
    await expect(page.getByTestId("verse-btn-1")).toHaveCount(0);
    await expect(page.getByTestId("theme-tone-toggle")).toHaveCount(0);
    await expect(page.getByTestId("bpm-display")).toHaveCount(0);
    // Must never auto-request microphone on Stage mount when permission is "prompt" (Safari refresh behavior).
    const micCallsOnMount = await page.evaluate(
      () => (window as unknown as { __getUserMediaCalls?: number }).__getUserMediaCalls ?? 0,
    );
    expect(micCallsOnMount).toBe(0);

    // Pressing Play when mic isn't granted yet MUST ask for microphone permission inside the user gesture.
    await page.getByTestId("play-pause-btn").click();
    await expect
      .poll(async () =>
        page.evaluate(
          () => (window as unknown as { __getUserMediaCalls?: number }).__getUserMediaCalls ?? 0,
        ),
      )
      .toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("play-pause-btn")).toHaveAccessibleName("Pause");
    // Voice and mix change with one click while the song plays; nothing else locks.
    for (const [control, field, value] of [
      ["my-part-Tenor", "myPart", "Tenor"],
      ["scaffold-off", "scaffoldMode", "off"],
      ["scaffold-solo", "scaffoldMode", "solo"],
      ["my-part-Soprano", "myPart", "Soprano"],
      ["scaffold-lead", "scaffoldMode", "lead"],
    ] as const) {
      await page.getByTestId(control).click();
      await expect(page.getByTestId(control)).toHaveAttribute("aria-pressed", "true");
      expect((await readStageHookState(page))?.[field]).toBe(value);
      await expect(page.getByTestId("play-pause-btn")).toHaveAccessibleName("Pause");
    }
    await expect(page.getByTestId("back-home-btn")).toBeVisible();
    await expect(page.getByTestId("song-switcher")).toBeEnabled();
    await page.getByTestId("settings-trigger").click();
    await expect(page.getByTestId("settings-popover")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("starting-pitch-btn")).toHaveCount(0);
    await page.getByTestId("play-pause-btn").click();
    await expect(page.getByTestId("sheet-music-stage")).toBeVisible();
    await expect(
      page.locator('[data-testid="sheet-music-stage"] svg.sheet-stage-svg'),
    ).toBeVisible();

    // Verify compact mobile portrait split shows active verse only (for crisp ~1x 2-system legibility)
    // and persistent V1 badge, with no redundant floating companion overlay on the pitch canvas.
    await expect(page.getByTestId("stage-verse-badge")).toHaveText("V1");
    await expect(page.getByTestId("live-voice-companion")).toHaveCount(0);
    const v1SplitCount = await page
      .locator('[data-testid="sheet-music-stage"] [data-verse="1"][data-active-verse="true"] text')
      .count();
    const v2SplitCount = await page
      .locator('[data-testid="sheet-music-stage"] [data-verse="2"] text')
      .count();
    expect(v1SplitCount).toBeGreaterThan(0);
    expect(v2SplitCount).toBe(0);

    // Custom Song Tile Picker modal opens with thumbnails and switches songs cleanly
    await page.getByTestId("song-switcher").click();
    const pickerModal = page.getByTestId("song-picker-modal");
    await expect(pickerModal).toBeVisible();
    await expect(pickerModal.getByTestId("song-picker-tile-old-hundredth")).toBeVisible();
    await pickerModal.getByTestId("song-picker-tile-old-hundredth").click();
    await expect(page).toHaveURL(/\/song\/old-hundredth/);
    await expect(pickerModal).toHaveCount(0);
    await page.getByTestId("song-switcher").click();
    await page
      .getByTestId("song-picker-modal")
      .getByTestId("song-picker-tile-o-come-o-come-emmanuel")
      .click();
    await expect(page).toHaveURL(/\/song\/o-come-o-come-emmanuel/);

    // One click in the top bar changes the view; full Sheet Music stacks all verses like a hymnal
    await page.getByTestId("view-mode-sheet").click();
    await expect(page.getByTestId("sheet-music-stage")).toBeVisible();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeHidden();
    const v1FullCount = await page
      .locator('[data-testid="sheet-music-stage"] [data-verse="1"][data-active-verse="true"] text')
      .count();
    const v2FullCount = await page
      .locator('[data-testid="sheet-music-stage"] [data-verse="2"][data-active-verse="false"] text')
      .count();
    expect(v1FullCount).toBeGreaterThan(0);
    expect(v2FullCount).toBeGreaterThan(0);
    // A click on a word goes to that word of that verse.
    for (const verse of [2, 1]) {
      const words = page.locator(`[data-testid="sheet-music-stage"] [data-verse="${verse}"] text`);
      const box = await words.nth(2).boundingBox();
      if (!box) throw new Error(`verse ${verse} is not on the page`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.getByTestId("stage-verse-badge")).toHaveText(`V${verse}`);
      expect((await readStageHookState(page))?.activeVerseNumber).toBe(verse);
      expect((await readStageHookState(page))?.currentBeat).toBeGreaterThan(0);
    }
    await page.getByTestId("view-mode-pitch").click();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
    await expect(page.getByTestId("sheet-music-stage")).toHaveCount(0);
    await page.getByTestId("view-mode-split").click();
    await expect(page.getByTestId("sheet-music-stage")).toBeVisible();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();

    // 4. Who you hear
    for (const mode of ["solo", "lead", "blend", "off", "lead"] as const) {
      await page.getByTestId(`scaffold-${mode}`).click();
      const s = await readStageHookState(page);
      expect(s?.scaffoldMode).toBe(mode);
    }

    // 5. Settings expansion: BPM Metronome slider, Verse selection, Instrument, Count-in, Zoom
    await page.getByTestId("settings-trigger").click();
    const popover = page.getByTestId("settings-popover");
    await expect(popover).toBeVisible();

    // Adjust BPM via infinite rotary metronome dial (0..2000 range + direct numeric entry)
    const dial = popover.getByTestId("bpm-dial");
    await expect(dial).toBeVisible();
    await expect(dial).toHaveAttribute("aria-valuemin", "0");
    await expect(dial).toHaveAttribute("aria-valuemax", "2000");

    // Verify extreme bounds via keyboard (End -> 2000, Home -> 0)
    await dial.focus();
    await page.keyboard.press("End");
    await expect(popover.getByTestId("settings-bpm-value")).toHaveText("2000 BPM");
    await page.keyboard.press("Home");
    await expect(popover.getByTestId("settings-bpm-value")).toHaveText("0 BPM");

    // Verify circular rotary drag increments BPM smoothly from 0
    const dialBox = await dial.boundingBox();
    expect(dialBox).not.toBeNull();
    if (dialBox) {
      const cx = dialBox.x + dialBox.width / 2;
      const cy = dialBox.y + dialBox.height / 2;
      const r = dialBox.width * 0.36;
      await page.mouse.move(cx, cy - r);
      await page.mouse.down();
      for (let deg = -90; deg <= 270; deg += 30) {
        const rad = (deg * Math.PI) / 180;
        await page.mouse.move(cx + Math.cos(rad) * r, cy + Math.sin(rad) * r);
      }
      await page.mouse.up();
    }
    const spunBpm = Number(await dial.getAttribute("aria-valuenow"));
    expect(spunBpm).toBeGreaterThan(20);

    // Tap center readout to enter exact 78 BPM
    await popover.getByTestId("settings-bpm-value").click();
    const bpmInput = popover.getByTestId("bpm-input");
    await expect(bpmInput).toBeVisible();
    await bpmInput.fill("78");
    await bpmInput.press("Enter");
    await expect(popover.getByTestId("settings-bpm-value")).toHaveText("78 BPM");

    // Select Verse 2 in settings + verify strophic Section pills (Refrain) & Whole-Song Loop toggle
    await popover.getByTestId("verse-btn-2").click();
    await expect(popover.getByTestId("verse-btn-2")).toHaveAttribute("aria-pressed", "true");
    await expect(popover.getByRole("button", { name: "Refrain" })).toBeVisible();

    await popover.getByRole("button", { name: "Church organ" }).click();
    await popover.getByRole("switch", { name: "Count-in" }).uncheck();
    await popover.getByRole("switch", { name: "Repeat song" }).check();
    expect((await readStageHookState(page))?.loopSong).toBe(true);
    await popover.getByRole("switch", { name: "Repeat song" }).uncheck();
    await popover.getByRole("switch", { name: "Show all voices" }).check();
    await popover.getByRole("button", { name: "Close settings" }).click();
    await expect(popover).toHaveCount(0);

    // Top-right BPM display reflects slider value & persistent V2 badge + sheet music switches to Verse 2
    await expect(page.getByTestId("bpm-display")).toContainText("78 BPM");
    await expect(page.getByTestId("stage-verse-badge")).toHaveText("V2");
    const v2ActiveCount = await page
      .locator('[data-testid="sheet-music-stage"] [data-verse="2"][data-active-verse="true"] text')
      .count();
    expect(v2ActiveCount).toBeGreaterThan(0);

    let hookState = await readStageHookState(page);
    expect(hookState?.timbre).toBe("organ");
    expect(hookState?.effectiveBpm).toBe(78);
    expect(hookState?.activeVerseNumber).toBe(2);
    expect(hookState?.countInEnabled).toBe(false);
    expect(hookState?.zoomMode).toBe("full-satb");

    // Dock Loop button toggles Current Phrase Loop directly for drilling
    const loopBtn = page.getByTestId("phrase-loop-btn");
    await expect(loopBtn).toHaveAttribute("aria-pressed", "false");
    await loopBtn.click();
    await expect(loopBtn).toHaveAttribute("aria-pressed", "true");
    hookState = await readStageHookState(page);
    expect(hookState?.loop).not.toBeNull();
    await loopBtn.click();
    await expect(loopBtn).toHaveAttribute("aria-pressed", "false");
    hookState = await readStageHookState(page);
    expect(hookState?.loop).toBeNull();

    // 6. Play / Pause transport, keyboard shortcut, Restart, Starting Pitch, and Canvas non-empty
    await page.getByTestId("starting-pitch-btn").click();
    const playPauseBtn = page.getByTestId("play-pause-btn");
    await playPauseBtn.click();
    await expect(playPauseBtn).toHaveAccessibleName("Pause");
    await expect
      .poll(async () => {
        const s = await readStageHookState(page);
        return s?.currentBeat ?? 0;
      })
      .toBeGreaterThan(0);

    // The space bar plays and pauses, whatever button was clicked last.
    await loopBtn.click();
    await page.keyboard.press("Space");
    await expect(playPauseBtn).toHaveAccessibleName("Play");
    await expect(loopBtn).toHaveAttribute("aria-pressed", "true");
    await loopBtn.click();
    hookState = await readStageHookState(page);
    expect(hookState?.status).toBe("paused");

    await page.getByTestId("restart-btn").click();
    hookState = await readStageHookState(page);
    expect(hookState?.currentBeat).toBe(0);

    await assertCanvasNonEmpty(page);

    // 7. Simulated pitch trace via window.__choirDioTest hook
    await page.evaluate(() => {
      const hook = (window as HookedWindow).__choirDioTest;
      if (!hook) throw new Error("Missing window.__choirDioTest hook");
      hook.seekBeat(3);
      hook.emitPitchFrame({ beat: 1.2, targetMidi: 67, centsDelta: 6, confidence: 0.94 });
      hook.emitPitchFrame({ beat: 1.8, targetMidi: 71, centsDelta: 55, confidence: 0.91 });
      hook.emitPitchFrame({ beat: 2.4, targetMidi: 71, centsDelta: 115, confidence: 0.89 });
      hook.emitPitchFrame({
        beat: 2.9,
        targetMidi: 71,
        centsDelta: null,
        confidence: 0.2,
        isBleedUncertain: true,
      });
    });

    hookState = await readStageHookState(page);
    expect(hookState?.traceCount).toBeGreaterThanOrEqual(4);
    await assertCanvasNonEmpty(page);

    // 8. End-of-run RecapSheet & Practice Weakest Phrase
    await page.evaluate(
      async ({ inPocketHz, offPitchHz }) => {
        const hook = (window as HookedWindow).__choirDioTest;
        if (!hook) throw new Error("Missing window.__choirDioTest hook");
        await hook.simulateRunEnd([
          {
            beat: 1.5,
            midi_target: 67,
            detected_hz: inPocketHz,
            confidence: 0.95,
            phrase_index: 0,
            ms_since_note_onset: 160,
            is_bleed_uncertain: false,
          },
          {
            beat: 2.5,
            midi_target: 67,
            detected_hz: inPocketHz,
            confidence: 0.95,
            phrase_index: 0,
            ms_since_note_onset: 220,
            is_bleed_uncertain: false,
          },
          {
            beat: 13.5,
            midi_target: 69,
            detected_hz: offPitchHz,
            confidence: 0.93,
            phrase_index: 1,
            ms_since_note_onset: 180,
            is_bleed_uncertain: false,
          },
          {
            beat: 14.5,
            midi_target: 69,
            detected_hz: offPitchHz,
            confidence: 0.93,
            phrase_index: 1,
            ms_since_note_onset: 240,
            is_bleed_uncertain: false,
          },
        ]);
      },
      { inPocketHz: midiToHz(67 + 0.05), offPitchHz: midiToHz(69 + 1.4) },
    );

    await expect(page.getByTestId("recap-sheet")).toBeVisible();
    await expect(page.getByTestId("recap-accuracy")).toContainText("%");
    await expect(page.getByTestId("phrase-heatmap")).toBeVisible();
    await expect(page.getByTestId("practice-weakest-btn")).toBeVisible();

    await page.getByTestId("practice-weakest-btn").click();
    await expect(page.getByTestId("recap-sheet")).toHaveCount(0);
    await expect(page.getByTestId("phrase-loop-btn")).toHaveAttribute("aria-pressed", "true");
    hookState = await readStageHookState(page);
    expect(hookState?.loop?.phraseIndex).toBe(1);

    if (hookState?.status === "playing" || hookState?.status === "counting-in") {
      await playPauseBtn.click();
    }

    // 9. Anonymous localStorage persistence across reload (no Sign In required)
    await page.getByTestId("back-home-btn").click();
    await expect(page.getByTestId("sunday-song-list")).toBeVisible();
    await expect(page.getByTestId("auth-trigger")).toHaveCount(0);

    const anonStorage = await page.evaluate(() => ({
      anonClientId: localStorage.getItem("choir_dio_anon_client_id"),
      personalBests: localStorage.getItem("choir_dio_personal_bests"),
    }));
    expect(anonStorage.anonClientId).toBeTruthy();
    expect(
      Object.keys(JSON.parse(anonStorage.personalBests ?? "{}")).length,
    ).toBeGreaterThanOrEqual(1);

    await page.reload();
    await expect(page.getByTestId("sunday-song-list")).toBeVisible();
    await expect(page.getByTestId("auth-trigger")).toHaveCount(0);
    await expect(
      page.getByTestId("sunday-song-o-come-o-come-emmanuel").locator(".best-badge"),
    ).toBeVisible();

    expect(errors, `Unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  });
});
