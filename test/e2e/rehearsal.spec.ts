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
  audibleParts: Record<string, boolean>;
  activeVerseNumber: number;
  activePhraseIndex: number;
  loop: { startBeat: number; endBeat: number; phraseIndex: number | null } | null;
  timbre: string;
  tempoScale: number;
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

type HookedWindow = Window & { __choirDioTest?: ChoirDioWindowHook };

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
  test("Home, Stage rehearsal, simulated pitch recap, multi-viewport layout, and Email OTP claim", async ({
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

    // 1. Home view across Portrait, Landscape, and Desktop
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    await expect(page).toHaveTitle("Choirdio");
    await expect(page.locator("h1.brand-title")).toHaveText("Choirdio");
    await expect(page.getByText("Four-Part Harmony")).toHaveCount(0);
    await expect(page.getByText("Los Altos")).toHaveCount(0);
    await expect(page.getByText("Choir Rehearsal")).toHaveCount(0);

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

    // Inline visual pulse strip (show don't tell) with accessible counts
    const pulseEl = page.getByTestId("community-pulse");
    await expect(pulseEl).toBeVisible();
    await expect(pulseEl.locator(".pulse-dot-item")).toHaveCount(4);
    const pulseAria = await pulseEl.getAttribute("aria-label");
    expect(pulseAria).toContain("Soprano");
    expect(pulseAria).toContain("Alto");
    expect(pulseAria).toContain("Tenor");
    expect(pulseAria).toContain("Bass");

    // Verify dynamic SVG sheet previews switch parts when changing top voice bar (and no repeated 4-button grid per card)
    const sundayCard = page.getByTestId("sunday-song-o-come-o-come-emmanuel");
    await expect(sundayCard.locator(".part-chips-grid")).toHaveCount(0);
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

    // Quick Light/Dark stained-glass toggle in Home header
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

    // Wait for window.__choirDioTest hook and score load
    await page.waitForFunction(() => Boolean((window as HookedWindow).__choirDioTest));

    // Check zero overflow + canvas sizing across all 3 viewports on Stage
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await assertZeroHorizontalOverflow(page, `Stage (${vp.name})`);
      const box = await page.getByTestId("pitch-roll-canvas").boundingBox();
      expect(box, `Stage canvas missing in ${vp.name}`).not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThan(200);
      expect(box?.height ?? 0).toBeGreaterThan(120);
    }
    await page.setViewportSize({ width: 390, height: 844 });

    // 3. Part switching
    await page.getByTestId("my-part-Tenor").click();
    await expect(page.getByTestId("my-part-Tenor")).toHaveAttribute("aria-pressed", "true");
    let hookState = await readStageHookState(page);
    expect(hookState?.myPart).toBe("Tenor");

    await page.getByTestId("my-part-Soprano").click();
    await expect(page.getByTestId("my-part-Soprano")).toHaveAttribute("aria-pressed", "true");

    // Verify redesigned Stage layout: split Sheet Music + Pitch Guide, compact 3-row dock, no mic-status-bar prose
    await expect(page.getByTestId("view-mode-split")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("sheet-music-stage")).toBeVisible();
    await expect(
      page.locator('[data-testid="sheet-music-stage"] svg.sheet-stage-svg'),
    ).toBeVisible();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
    await expect(page.getByTestId("mic-status-bar")).toHaveCount(0);
    await expect(page.getByTestId("live-voice-companion")).toBeVisible();
    await expect(page.getByTestId("mic-toggle-btn")).toBeVisible();
    await expect(page.getByTestId("restart-btn")).toBeVisible();
    await expect(page.getByTestId("voices-popover-btn")).toBeVisible();
    await expect(page.getByTestId("verse-btn-1")).toContainText("Verse 1");
    await expect(page.getByText("Practice Logged")).toHaveCount(0);

    await page.getByTestId("sheet-layout-grand").click();
    await expect(page.getByTestId("sheet-layout-grand")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("sheet-layout-part").click();

    await page.getByTestId("view-mode-sheet").click();
    await expect(page.getByTestId("sheet-music-stage")).toBeVisible();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeHidden();
    await page.getByTestId("view-mode-pitch").click();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();
    await expect(page.getByTestId("sheet-music-stage")).toHaveCount(0);
    await page.getByTestId("view-mode-split").click();
    await expect(page.getByTestId("sheet-music-stage")).toBeVisible();
    await expect(page.getByTestId("pitch-roll-canvas")).toBeVisible();

    await expect(page.getByTestId("scaffold-solo")).toContainText("Only My Part");
    await expect(page.getByTestId("scaffold-lead")).toContainText("Mostly My Part");
    await expect(page.getByTestId("scaffold-blend")).toContainText("All Parts Equal");
    await expect(page.getByTestId("scaffold-off")).toContainText("Other Parts Only");

    // 4. Scaffold ladder: Only My Part -> Mostly My Part -> All Parts Equal -> Other Parts Only -> Mostly My Part
    for (const mode of ["solo", "lead", "blend", "off", "lead"] as const) {
      await page.getByTestId(`scaffold-${mode}`).click();
      await expect(page.getByTestId(`scaffold-${mode}`)).toHaveAttribute("aria-pressed", "true");
      hookState = await readStageHookState(page);
      expect(hookState?.scaffoldMode).toBe(mode);
    }

    // 5. Voice toggles via compact Voices popover
    await page.getByTestId("voices-popover-btn").click();
    await expect(page.getByTestId("voices-popover")).toBeVisible();
    await page.getByTestId("voice-toggle-Alto").click();
    await expect(page.getByTestId("voice-toggle-Alto")).toHaveAttribute("aria-pressed", "false");
    hookState = await readStageHookState(page);
    expect(hookState?.audibleParts.Alto).toBe(false);
    await expect(page.getByTestId("voices-popover-btn")).toContainText("3/4");

    await page.getByTestId("voice-toggle-Alto").click();
    await expect(page.getByTestId("voice-toggle-Alto")).toHaveAttribute("aria-pressed", "true");
    await page
      .getByTestId("voices-popover")
      .getByRole("button", { name: "Close Play Voices" })
      .click();
    await expect(page.getByTestId("voices-popover")).toHaveCount(0);

    // 6. SettingsPopover controls + visible tempo badge
    await page.getByTestId("settings-trigger").click();
    const popover = page.getByTestId("settings-popover");
    await expect(popover).toBeVisible();

    await popover.getByRole("button", { name: "Warm Pad" }).click();
    await popover.getByRole("button", { name: "85%" }).click();
    await popover
      .getByRole("group", { name: "Count-in" })
      .getByRole("button", { name: "Off" })
      .click();
    await popover.getByRole("button", { name: "All Four Parts" }).click();
    await popover.getByRole("button", { name: "Close settings" }).click();
    await expect(popover).toHaveCount(0);
    await expect(page.getByTestId("tempo-badge")).toHaveText("85%");

    hookState = await readStageHookState(page);
    expect(hookState?.timbre).toBe("pad");
    expect(hookState?.tempoScale).toBe(0.85);
    expect(hookState?.countInEnabled).toBe(false);
    expect(hookState?.zoomMode).toBe("full-satb");

    // 7. Verse toggle
    await page.getByTestId("verse-btn-2").click();
    await expect(page.getByTestId("verse-btn-2")).toHaveAttribute("aria-pressed", "true");
    hookState = await readStageHookState(page);
    expect(hookState?.activeVerseNumber).toBe(2);

    // 8. Play / Pause transport, keyboard shortcut, Restart, and Canvas non-empty verification
    const playPauseBtn = page.getByTestId("play-pause-btn");
    await playPauseBtn.click();
    await expect(playPauseBtn).toContainText("Pause");
    await expect
      .poll(async () => {
        const s = await readStageHookState(page);
        return s?.currentBeat ?? 0;
      })
      .toBeGreaterThan(0);

    await page.keyboard.press("Space");
    await expect(playPauseBtn).toContainText("Play");
    hookState = await readStageHookState(page);
    expect(hookState?.status).toBe("paused");

    await page.getByTestId("restart-btn").click();
    hookState = await readStageHookState(page);
    expect(hookState?.currentBeat).toBe(0);

    await assertCanvasNonEmpty(page);

    // 9. Simulated pitch trace via window.__choirDioTest hook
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

    // 10. End-of-run RecapSheet & Practice Weakest Phrase (phrase 1 weakest)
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

    // Pause before navigating back Home
    if (hookState?.status === "playing" || hookState?.status === "counting-in") {
      await playPauseBtn.click();
    }

    // 11. Auth: Email OTP + anonymous localStorage run claim
    await page.getByTestId("back-home-btn").click();
    await expect(page.getByTestId("sunday-song-list")).toBeVisible();

    const anonStorageBeforeAuth = await page.evaluate(() => ({
      anonClientId: localStorage.getItem("choir_dio_anon_client_id"),
      anonRuns: localStorage.getItem("choir_dio_anon_runs"),
    }));
    expect(anonStorageBeforeAuth.anonClientId).toBeTruthy();
    expect(JSON.parse(anonStorageBeforeAuth.anonRuns ?? "[]").length).toBeGreaterThanOrEqual(1);

    await page.getByTestId("auth-trigger").click();
    const authModal = page.getByTestId("auth-modal");
    await expect(authModal).toBeVisible();

    const testEmail = `e2e-${Date.now()}@choir.test`;
    await authModal.getByLabel("Email address").fill(testEmail);

    const otpStartPromise = page.waitForResponse(
      (res) => res.url().includes("/api/auth/email/start") && res.request().method() === "POST",
    );
    await authModal.getByRole("button", { name: "Send 6-digit code" }).click();
    const otpStartRes = await otpStartPromise;
    expect(otpStartRes.status()).toBe(200);
    const otpStartJson = (await otpStartRes.json()) as { ok: boolean; dev_code?: string };
    expect(otpStartJson.ok).toBe(true);
    expect(otpStartJson.dev_code).toMatch(/^\d{6}$/);

    await expect(page.getByTestId("dev-otp-hint")).toContainText(otpStartJson.dev_code ?? "");
    await authModal.getByLabel("6-digit verification code").fill(otpStartJson.dev_code ?? "");

    const verifyPromise = page.waitForResponse(
      (res) => res.url().includes("/api/auth/email/verify") && res.request().method() === "POST",
    );
    const claimPromise = page.waitForResponse(
      (res) => res.url().includes("/api/me/claim") && res.request().method() === "POST",
    );
    await authModal.getByRole("button", { name: "Verify & Sign In" }).click();

    const [verifyRes, claimRes] = await Promise.all([verifyPromise, claimPromise]);
    expect(verifyRes.status()).toBe(200);
    expect(claimRes.status()).toBe(200);

    await expect(page.getByTestId("private-history-list")).toBeVisible();
    await expect(page.getByTestId("private-history-list")).toContainText(
      "O Come, O Come, Emmanuel",
    );

    const anonRunsAfterClaim = await page.evaluate(() =>
      localStorage.getItem("choir_dio_anon_runs"),
    );
    expect(JSON.parse(anonRunsAfterClaim ?? "[]")).toEqual([]);

    // Confirm cookie session persists across reload and Sign Out cleans up
    await page.reload();
    await expect(page.getByTestId("auth-trigger")).not.toHaveText("Sign In");
    await page.getByTestId("auth-trigger").click();
    await expect(page.getByTestId("private-history-list")).toContainText(
      "O Come, O Come, Emmanuel",
    );
    await page.getByTestId("auth-modal").getByRole("button", { name: "Sign Out" }).click();
    await expect(page.getByTestId("auth-modal").getByLabel("Email address")).toBeVisible();

    // 12. /design-contest renders all 4 Stained-Glass Vesper Rose & Teal vibe cards cleanly
    await page
      .getByTestId("auth-modal")
      .getByRole("button", { name: "Close account modal" })
      .click();
    await page.getByTestId("design-contest-link").click();
    await expect(page).toHaveURL(/\/design-contest/);
    await expect(page.getByTestId("design-contest-view")).toBeVisible();
    for (const id of [
      "stained-sunlight",
      "stained-rose-window",
      "stained-clerestory",
      "cathedral-glass",
    ]) {
      await expect(page.getByTestId(`style-card-${id}`)).toBeVisible();
    }
    await page.getByTestId("contest-simulate-singing").click();
    await expect(page.getByTestId("contest-simulate-singing")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await page.getByTestId("contest-simulate-singing").click();
    await page.getByTestId("select-style-cathedral-glass").click();
    await expect(page.getByTestId("select-style-cathedral-glass")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const darkGlassState = await page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      tone: document.documentElement.dataset.tone,
    }));
    expect(darkGlassState).toEqual({ style: "cathedral-glass", tone: "dark" });
    await assertZeroHorizontalOverflow(page, "Design Contest (Cathedral Glass)");
    await page.getByTestId("select-style-stained-rose-window").click();
    const roseWindowState = await page.evaluate(() => ({
      style: document.documentElement.dataset.style,
      tone: document.documentElement.dataset.tone,
    }));
    expect(roseWindowState).toEqual({ style: "stained-rose-window", tone: "light" });
    await page.getByTestId("select-style-stained-sunlight").click();
    await page.getByTestId("contest-back-btn").click();
    await expect(page.getByTestId("sunday-song-list")).toBeVisible();

    expect(errors, `Unexpected browser errors:\n${errors.join("\n")}`).toEqual([]);
  });
});
