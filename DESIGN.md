# choir-dio — Design Document

> **One-line pitch:** A portrait-first mobile rehearsal companion for SATB church singing—open Sunday’s link, pick your voice part, hold your line against the harmony, and get calm real-time pitch feedback with zero login friction.

---

## 1. Product Principles & Scope

### Core Job
Help congregants and choir members (mixed ear-learners and sight-readers who generally know their voice part) **learn their line and hold it against the other voices**.

### Design Tenets ("The Best Part Is No Part")
1. **Zero-friction entry:** Open link → see *This Sunday’s* hymns → tap a song & part → sing immediately. Login is strictly optional.
2. **Decouple identity from audio:** **My Part** (visual highlight, vertical framing, pitch target) is independent of **What I Hear** (audio balance and voice toggles). Muting your own part never hides its visual guide.
3. **Calm rehearsal room, not neon arcade:** High legibility, gentle hit/miss color gradients, and actionable phrase feedback rather than harsh traffic-light judgment or visual noise.
4. **Pitch tracking is an enhancement, never a prerequisite:** Full rehearsal value works with mic off; mic is opt-in per session so audio quality never degrades unexpectedly.
5. **Beat-based music representation:** All timings live in musical beats (not raw seconds) so tempo scaling, count-ins, pickup beats, and phrase loops remain mathematically exact.

### Explicit Non-Goals (v1)
- No 4-fader mixing console or DAW controls.
- No "pause and wait for the right pitch" mode (playback flows continuously like Guitar Hero / Rocksmith).
- No congregant uploads, score editing, or public social leaderboards.
- No server-side LLM API billing (PDF transcription runs locally via T3 + BAML schemas).
- No public hosting of raw scanned hymnal PDFs (copyright hygiene; PDFs remain local for authoring/QA).

---

## 2. User Experience & Screen Architecture

### 2.1 Home (`/`)
- **This Sunday (default view):** Active `ServiceSet` displayed front-and-center in liturgical order (e.g., *Procession*, *Sermon*, *Offering*, *Communion 1/2*, *Closing*), visually distinct from archived music.
- **Community Pulse Strip:** Compact, anonymous aggregate metrics (e.g., *"47 parts rehearsed for Advent 2 · S 14 · A 12 · T 13 · B 8"*). Private per-singer data is never exposed.
- **Permanent Searchable Archive:** Instant filter/search below or via tab (by title, tune name, or service/season).
- **No sign-in:** practice stats persist anonymously in `localStorage` (accounts removed 2026-12; see git history).

### 2.2 Rehearsal Stage (`/song/:slug`)
Built **natively for mobile portrait** (~390×844 viewport), expanding lookahead horizon naturally in **landscape** and on **MacBook**.

```
┌──────────────────────────────────────┐
│ ←  Song title ▾           [voice V1 ⚙]│  Back, song picker, one Settings chip
├──────────────────────────────────────┤
│  Sheet music                         │
├──────────────────────────────────────┤
│     ~~~~●  ════════   ═════          │  Pitch roll, "Now" line at 28%
│  syl- la- ble                        │  Lyrics
├──────────────────────────────────────┤
│  [Loop] [Mic] [Who you hear] [Pitch] [▶]│  One row
└──────────────────────────────────────┘
```

While singing, only the score, Loop, Mic, Who you hear and Pause remain usable. Everything else
comes back on pause. Restart appears only when paused mid-song. View, tempo, verse, section,
instrument, count-in and microphone live in Settings. The tempo shows on the chip only when changed.
The theme switch and GitHub link are on Home only.

#### Pitch-Roll Geometry & Visual Craft
- **Orientation:** **Horizontal scrolling pitch-roll** in both portrait and landscape (pitch = vertical axis, higher = up; time scrolls right → left). Keeps "higher pitch = higher on screen" intuitive and lets syllable-synced lyrics read naturally left-to-right.
- **Fixed Asymmetric "Now" Line:** Pinned at ~28% from left—providing ~72% upcoming lookahead and ~28% immediate trailing wake so singers inspect drift right after singing a note without stopping.
- **Tessitura Auto-Zoom + Diatonic Grid:** Vertical axis zooms to `My Part`’s range (+2 semitones padding) for crisp intonation legibility on phones. Subtle horizontal gridlines mark the song’s **diatonic scale tones** (firmer anchor on Tonic `Do` and Fifth `Sol`) rather than a cramped 88-key piano strip. Settings popover includes a `Full SATB Zoom` toggle.
- **Figure-Ground Hierarchy:**
  - **My Part:** Prominent rounded note ribbons whose vertical height *physically represents the in-tune pocket* (±40¢). Crisp onset ticks distinguish repeated notes on the same pitch from sustained notes.
  - **Other Voices:** **Visible and softly faded by default** (~18% opacity contours on a background plane; out-of-frame voices softly edge-fade unless zoomed out).
- **Explicit, Non-Jarring Hit/Miss Gradient:** Live vocal trace renders as a smooth ink ribbon behind the Now line—shifting gently along a calm gradient from **sage/emerald** (centered in-pocket) → **warm amber** (drifting 40–75¢) → **muted coral/terracotta** (>75¢ off), while vertical position shows sharp vs. flat immediately. Unvoiced consonants, breaths, and uncertain readings break cleanly into faint neutral dots—never false "miss" flashes.
- **Syllable-Synced Lyrics (Progressive Enhancement):** Displayed horizontally synced along the stage when present in song data; gracefully degrades to phrase-level subtitle lines or hides cleanly when absent.
- **Multi-Verse & Section Support:**
  - *Strophic hymns:* Store one musical score with a `V1 / V2 / V3 / V4` switcher (and optional auto-advance through verses) that swaps lyrics in place.
  - *Through-composed anthems:* Named section pills (`Intro`, `Verse`, `Refrain`, `Bridge`, `Amen`) + phrase markers for instant jumping.
- **Tactile Navigation & Minimalist Controls:**
  - Drag horizontally directly on the pitch-roll to scrub, with magnetic snap to phrase/measure boundaries.
  - **`♩ Pitch` button:** Plays a brief resonant chime of your part’s opening note.
  - **`↺ Phrase` & A–B Loop:** One-tap jump back to current phrase start (or toggle phrase/A–B loop); loop seams always respect **pickup beats (anacruses)**.
  - **Who you hear:** `Only me`, `Mostly me` (default), `Everyone`, `Others`.

### 2.3 End-of-Run Recap (Rocksmith / Yousician Style)
Shown as a lightweight bottom sheet when a song finishes:
- **With Mic On:**
  - Overall **In-Tune %** + comparison vs. personal best (e.g., `84% (+9% personal best)`).
  - **Phrase Heatmap:** Compact horizontal bar showing accuracy per phrase so trouble spots jump out immediately.
  - **Primary CTA:** **`Practice Weakest Phrase`** (launches straight into a looped A–B rehearsal of that exact phrase with breath count-in), alongside **`Run Again`** and **`Next Sunday Song`**.
- **With Mic Off:** Brief **"Practice Logged"** confirmation + **`Run Again`** / **`Next Sunday Song`**.

---

## 3. Audio, Timing & Pitch-Tracking Architecture

### 3.1 Master Clock & Sampled Synthesis
- **Single source of time:** `AudioContext.currentTime` drives both Web Audio note scheduling (100 ms lookahead queue) and `requestAnimationFrame` Canvas rendering (60/120 fps), eliminating audio/visual drift.
- **Recorded instruments:** `scripts/build-samples.py` builds both from lossless public recordings, retuned to A440 and level-matched (−21 LUFS per note set). The grand piano is a Yamaha C5 (Salamander Grand V3) with two hammer strengths every three semitones and the recorded string resonance on release. The organ is Bureå Church, Sweden: five ranks recorded on every semitone in stereo, looped without an audible seam, with the church's own release tail. A song downloads only the notes it uses (about 2.5–2.9 MB piano, 0.9 MB organ), cached permanently by the Service Worker.
- **Mixer:** one Rust/WASM `AudioWorklet` (`dsp/mixer.rs`) plays everything: voices, stand-in tones, count-in clicks, room and limiter. The browser only decodes AAC. Recordings stay in memory as 4-bit ADPCM, an eighth of their decoded size. The page sends notes about 0.2 s ahead.
- **Rendering:** the score and the sung ink are drawn once and scrolled by the compositor. The main thread updates the voice about 30 times a second.
- **Pickup-Aware Count-In:** Subtle wooden click + tonic/starting-note chord cue timed cleanly before beat 1 (or the pickup beat), scaled identically with tempo.

### 3.2 Vocal Pitch Detection (Octave-Equivalent & Psychoacoustic)
- Runs in a dedicated **`AudioWorklet`** (zero main-thread jank) using **YIN / pYIN** autocorrelation over a ~46 ms rolling window (~2048 samples @ 44.1/48 kHz).
- **Octave Equivalence:** Matching reduces both detected $f_0$ and target MIDI pitch to pitch-class space modulo 1200 cents (`delta ∈ [-600, +600]¢`), so octave displacement never penalizes a singer.
- **Vocal-Friendly Calibration:**
  - **Voicing gate:** Rejects unvoiced consonants (`s/t/k`) and silence via YIN periodicity confidence + RMS floor.
  - **Onset grace:** First ~100 ms of each note allows natural vocal scoop without scoring penalty.
  - **Vibrato-center smoothing:** ~90 ms median/EMA filter tracks center pitch cleanly without freezing live feel.
  - **Choral pocket:** ±40¢ = in-tune hit (accommodates Just Intonation pure major thirds ~14¢ off 12-TET piano), 40–75¢ = gentle drift gradient, >75¢ = off-pitch tint.

### 3.3 Built-in Speaker + Mic Strategy (iPhone & MacBook)
Because built-in speakers sit centimeters from built-in mics—and iOS Safari Web Audio does not consistently pass through OS hardware AEC:
1. **Mic stays off until tapped** (also avoids iOS Bluetooth HFP/SCO hands-free audio degradation).
2. Request `getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })`: with any of these on, the system turns the piano down whenever the singer sings. The pitch detector filters out what the speakers play itself (`dsp/echo.rs`).
3. **Bleed Confidence Gating:** Compare detected pitch/amplitude against active accompaniment frames. When speaker bleed dominates (common if `My Part` is loud on bare speaker), mark frames **uncertain** (neutral break) instead of logging fake 98% hits, and show a single dismissible hint: *"Using speakers? Switch Guide to **Lead** or **Off**, or use headphones for sharper tracking."*

---

## 4. BAML-Centric Architecture & Local T3 Ingestion Pipeline

### 4.1 System Overview

```mermaid
flowchart LR
  subgraph Local["Local Authoring & QA ($0 API Cost)"]
    PDF["Scanned Hymnal PDF\n(e.g. Advent 2.pdf)"] --> Prep["choir-ingest prep\n(300dpi page PNGs)"]
    Prep --> T3["SOTA Model via T3\n(Gemini 4 Neon / Opus 5.5)"]
    T3 --> Verify["BAML SAP + Musical\nValidator (Rust/WASM)"]
    Verify -->|anomalies| T3
    Verify --> QA["Local Side-by-Side QA\n(PDF Scan + Live Player)"]
    QA -->|approve| Pub["choir-ingest publish"]
  end

  subgraph CF["Cloudflare ($5/mo Workers Paid)"]
    Worker["Cloudflare Worker\n(API + BAML WASM + Static PWA)"]
    D1[("Cloudflare D1\nSets, Songs, Users, Runs")]
    R2[("Cloudflare R2\nSong JSON + Audio Samples")]
    Pub --> Worker
    Worker <--> D1
    Worker <--> R2
  end

  subgraph Client["Mobile / Desktop Browser (PWA)"]
    UI["Lean TS SPA + Canvas 2D\n+ Web Audio + AudioWorklet"]
    Worker <--> UI
  end
```

### 4.2 Where BAML Lives ("BAML As Much As Possible")
[BAML](https://github.com/boundaryml/baml) (Rust compiler → TypeScript / WASM targets) acts as the **single source of truth** across ingestion, edge Worker logic, and frontend types:
1. **`baml/schema.baml` (Canonical Contracts):** Defines every domain entity (`SongScore`, `ServiceSet`, `Section`, `Phrase`, `VoicePart`, `NoteEvent`, `VerseLyrics`, `SyllableAnchor`, `PracticeRun`, `RecapSummary`, `HomePulse`). Compiled via `baml generate` into strict TypeScript types shared by CLI, Cloudflare Worker, and browser SPA.
2. **`baml/ingest.baml` (Extraction & Deterministic Musical Validation):** Holds both the typed multimodal extraction prompt specs (so the pipeline works seamlessly either via local T3 agent runs *or* direct LLM API calls later) and deterministic BAML/Rust validators checking:
   - Measure beat-sum invariants (flagging missing/extra eighth notes or broken pickups).
   - Voice-range & crossing anomalies (e.g., Tenor accidentally transcribed an octave too high).
   - Simultaneous SATB phrase alignment & loop-seam continuity.
   - Syllable-to-note count validation per verse.
3. **`baml/recap.baml` (Shared Domain Logic → WASM on Cloudflare Workers):** Pure deterministic functions for computing `RecapSummary`, selecting the weakest phrase, calculating progression deltas, and aggregating safe Home community metrics.

### 4.3 Canonical Song Data Contract (`baml/schema.baml` Excerpt)
```baml
enum PartName {
  Soprano
  Alto
  Tenor
  Bass
}

class NoteEvent {
  start_beat float       // 0-indexed musical beat (supports pickup_beats offset)
  duration_beat float
  midi int               // 0–127 concert pitch
  articulated bool       // true = fresh attack; false = tied continuation
  phrase_index int
}

class Phrase {
  index int
  start_beat float       // pickup-aware musical start
  end_beat float
  section_name string?
  caption string?        // fallback phrase-level lyric if un-syllabified
}

class SyllableAnchor {
  start_beat float
  text string
  hyphen_next bool
}

class VerseLyrics {
  verse_number int
  syllables SyllableAnchor[]
}

class SongScore {
  slug string
  title string
  tune_name string?
  composer string?
  key_tonic_pc int       // 0=C .. 11=B (drives diatonic pitch-roll grid)
  mode string            // "major" | "minor"
  beats_per_measure int
  beat_unit int          // e.g. 4 for quarter, 2 for half
  pickup_beats float     // anacrusis before bar 1
  default_bpm int
  total_beats float
  is_strophic bool
  phrases Phrase[]
  parts map<PartName, NoteEvent[]>
  verses VerseLyrics[]   // optional; empty degrades cleanly to lyric-less view
}
```

### 4.4 Local T3 Authoring & Human-in-the-Loop QA Workflow
Because 300-DPI scanned hymnals (`Advent 2.pdf`, `Advent 3.pdf`) still cause occasional vision-model misreads (ledger lines, key-signature accidentals, dotted rhythms):
1. `choir-ingest prep "Advent 2.pdf"` renders clean per-page PNGs and generates the T3 task bundle referencing `baml/schema.baml`.
2. A SOTA model via T3 (`antigravity/gemini-4-neon` or `claudeAgent/claude-opus-5-5`) outputs candidate `SongScore` JSON files.
3. `choir-ingest verify` runs BAML Schema-Aligned Parsing + musical invariant checks; any failed measure/range check prints exact measure & voice errors for an immediate 1-turn T3 repair.
4. `choir-ingest preview` launches a **local QA view** reusing the actual rehearsal player **side-by-side with the local scanned PDF page**—letting you audition S/A/T/B in ~60 seconds per hymn, fix a stray accidental/tempo/key inline if needed, and mark approved.
5. `choir-ingest publish --service "Advent 2" --date 2026-12-06` uploads only validated Song JSON to Cloudflare R2 and updates D1 (`is_current = 1` for the active Sunday). Raw PDFs never leave your machine.

---

## 5. Cloudflare Infrastructure, Data Model & Auth ($5/mo Plan)

| Layer | Technology | Cost / Fit |
|---|---|---|
| **Frontend (PWA)** | One Rust/WASM program (`rust/app`) with a small TypeScript host, Canvas 2D pitch view, `AudioWorklet` DSP | Served via Cloudflare Workers Static Assets (included) |
| **API & Edge Logic** | Cloudflare Worker (TypeScript + BAML WASM runtime) | Included in $5/mo Workers Paid (10M req/mo) |
| **Relational DB** | **Cloudflare D1** (SQLite) | Included (5 GB storage, 25B rows read/mo) |
| **Object Storage** | **Cloudflare R2** (versioned Song JSON + cached piano/pad audio samples) | Free tier (10 GB storage, zero egress fees) |
| **Auth** | None for singers; bearer `ADMIN_PUBLISH_TOKEN` for publishing | $0/mo |

### Core D1 Tables
- `songs` (`id`, `slug`, `title`, `tune_name`, `key_tonic_pc`, `default_bpm`, `has_lyrics`, `r2_key`, `version`, `created_at`)
- `service_sets` (`id`, `slug`, `label`, `service_date`, `is_current`) + `service_set_songs` (`service_set_id`, `song_id`, `sort_order`, `liturgical_role`)
- `users` + `sessions` + `email_otps` + `oauth_states` (legacy, unused since accounts were removed)
- `practice_runs` (`id`, `user_id` nullable, `anon_client_id`, `song_id`, `part`, `mic_enabled`, `accuracy_pct`, `phrase_scores_json`, `weakest_phrase_idx`, `completed_at`)
- `service_pulse_cache` (fast rollup table/KV key updated via `ctx.waitUntil()` on every completed run for sub-10 ms Home metrics)

### Minimal API Surface
- `GET /api/home` — Current `ServiceSet` + song summaries + Home community pulse metrics.
- `GET /api/songs?q=` — Searchable archive.
- `GET /api/songs/:slug` — Song metadata + immutable R2 `SongScore` JSON (edge-cached).
- `POST /api/runs` — Record run (anonymous), return updated personal best/delta, async-update aggregate counters.
- `POST /api/admin/publish` — Signed bearer-token endpoint used by `choir-ingest publish`.

---

## 6. Key Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Speaker → mic bleed on iPhone/MacBook** | Pitch tracker locks onto piano instead of voice, showing false hits or misses | Mic opt-in; WebRTC loopback AEC where supported; accompaniment-bleed confidence gating (uncertain ≠ miss); gentle hint to use `Lead`/`Off` guide or headphones. |
| **iOS Safari audio unlock & tab suspension** | Silent playback or stalled clock after screen lock | Explicit `AudioContext.resume()` on first Play tap; clean pause/resync on `visibilitychange`. |
| **Vision-LLM transcription mistakes on scans** | Congregants rehearse a wrong accidental or rhythm all week | BAML deterministic measure/range validator + mandatory 60-second local side-by-side PDF audition step before publish. |
| **Copyrighted modern hymn scans** | Legal exposure on open-by-link site | Raw PDF scans never uploaded; optional per-song `lyrics_enabled` flag if modern text ever needs suppression. |

---

## 7. Phased Rollout Plan

1. **Phase 1 — BAML Contracts, Ingestion QA & Core Visual Player**
   - Author `baml/schema.baml` + `baml/ingest.baml` and build `choir-ingest` (`prep`, `verify`, side-by-side `preview`, `publish`).
   - Transcribe and verify one full Sunday set (`Advent 2.pdf` or `Trinity_23.pdf`) as our golden fixture.
   - Build Cloudflare Worker + D1 + R2 backend + portrait-first PWA: Home (*This Sunday* + searchable archive), Rehearsal Stage (horizontal pitch-roll, faded other parts, sampled piano + warm pad, `My Part` + `Solo/Lead/Blend/Off` + `S/A/T/B` toggles, tempo/count-in, phrase/A–B loop, multi-verse syllable lyrics).
2. **Phase 2 — Live Pitch Tracking, Recap & Community Pulse**
   - AudioWorklet octave-equivalent YIN/pYIN engine + speaker-bleed AEC/gating + smooth hit/miss gradient trace.
   - `baml/recap.baml` WASM logic + Rocksmith-style end-of-run recap + one-tap `Practice Weakest Phrase`.
   - Anonymous Home aggregate metrics (`parts rehearsed` pulse strip).
3. **Phase 3 — Polish**
   - Offline PWA caching and real-device QA pass on iPhone Safari + MacBook.
