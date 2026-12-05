# choir-dio

A portrait-first mobile rehearsal companion for SATB church singing—open Sunday’s link, pick your voice part, hold your line against the harmony, and get calm real-time pitch feedback with zero login friction.

## Architecture

- **Frontend PWA (`src/web/`)**: Preact + Vite SPA (`dist/client`), zero-allocation Canvas 2D horizontal pitch-roll (`src/web/stage/renderer.ts`), sampled Web Audio playback (`src/web/audio/engine.ts`), and off-main-thread `AudioWorklet` YIN/pYIN pitch tracking (`src/web/pitch/`).
- **Edge API (`src/worker/`)**: Hono on Cloudflare Workers (`workerd` + `nodejs_compat`), serving static PWA assets via Workers Static Assets, relational state in Cloudflare D1 (`DB`), and immutable versioned `SongScore` JSON + audio samples in Cloudflare R2 (`BUCKET`).
- **BAML Single Source of Truth (`baml_src/`)**:
  - `schema.baml` — Canonical domain contracts (`SongScore`, `ServiceSet`, `PracticeRunInput`, `RecapSummary`, `HomePulse`, `ValidationReport`).
  - `validation.baml` — Deterministic musical invariant checks (beat sums, pickup/anacrusis alignment, SATB tessitura ranges & crossings, loop seams, syllable counts, plus `ParseAndValidateSongScore` via `baml.sap.parse`).
  - `recap.baml` — Pure deterministic scoring (octave-equivalent cents delta, phrase heatmap, weakest phrase selection, personal-best delta, Community Pulse rollup, archive search).
  - `ingest.baml` — Typed multimodal LLM extraction & repair specs (`ExtractHymnPage`, `RepairHymnScore`).
  - `tests.baml` — Native `baml test` suite.
  - `baml generate` emits two typed SDKs via `baml.toml`: `src/gen/baml-web` (Cloudflare `workerd` WASM) and `src/gen/baml-node` (Node N-API for `choir-ingest` CLI), wrapped cleanly behind `src/shared/baml.ts`.

## Local Development

### Prerequisites

- Node.js 24+ and `pnpm` 11+
- [BAML CLI](https://boundaryml.com) toolchain `0.26.0`
- `ffmpeg` (only if regenerating `public/samples/`) and `pdftoppm` (`poppler`, only for PDF rendering in `choir-ingest prep`)

```bash
pnpm install
pnpm baml:gen
pnpm baml:check && pnpm baml:test
pnpm test
```

Generate audio samples (if needed) and build:

```bash
pnpm samples:gen
pnpm build
npx tsx scripts/check-bundle-size.ts --client-only
```

Seed local Wrangler D1 + R2 with the public-domain golden fixtures (`fixtures/*.json`) and start local Worker dev:

```bash
npx wrangler d1 migrations apply DB --local --force
pnpm ingest publish fixtures --service "Advent 2" --date 2026-12-06 --current --local
npx wrangler dev --local --port 8787
```

## Local PDF Ingestion & QA (`choir-ingest`)

Scanned hymnal PDFs stay strictly local (`.local/` and `*.pdf` are gitignored; zero server-side LLM API costs). Example workflow with `Advent 2.pdf`:

1. **Render 300 DPI PNG pages & T3 task bundle**:

   ```bash
   pnpm ingest prep "$HOME/Downloads/Advent 2.pdf" --out .local/advent-2 --service "Advent 2"
   ```
2. **Transcribe & deterministically validate against BAML**:
   Run your local SOTA vision model against `.local/advent-2/T3_TASK.md` (or pass `--llm` during `prep` if `GEMINI_API_KEY` is set), then verify every measure, pickup, voice range, and syllable:

   ```bash
   pnpm ingest verify .local/advent-2/songs --fix-hints
   ```
3. **60-second side-by-side PDF & live audio QA**:

   ```bash
   pnpm ingest preview .local/advent-2
   ```
4. **Publish validated scores**:

   ```bash
   # Local Wrangler dev:
   pnpm ingest publish .local/advent-2 --service "Advent 2" --date 2026-12-06 --current --local

   # Production Cloudflare Worker:
   pnpm ingest publish .local/advent-2 --service "Advent 2" --date 2026-12-06 --current \
     --url https://choir-dio.<your-subdomain>.workers.dev \
     --token "<ADMIN_PUBLISH_TOKEN>"
   ```

## Cloudflare $5/mo Deployment

Runs on Cloudflare Workers Paid ($5/mo for Workers + D1 + R2 + Static Assets, including BAML `workerd` WASM under the 10 MiB compressed Worker limit).

1. Provision D1 (`choir-dio-db`) and R2 (`choir-dio-assets`) idempotently:

   ```bash
   ./scripts/bootstrap-cf.sh
   ```
2. Put the printed `database_id` into `wrangler.jsonc`, then configure secrets (`ADMIN_PUBLISH_TOKEN` required; `RESEND_API_KEY` / `EMAIL_FROM` / `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` optional).
3. Ship a committed change directly from local checkout (`pnpm ship`) or deploy via CI:

   ```bash
   pnpm check   # 2-phase parallel BAML + Biome + tsc + Vite + Vitest + budgets
   pnpm ship    # Refuses dirty tree; checks -> conditional migrate/R2 -> deploy -> push + 8-poll live check
   ```

   Pass `--migrate`, `--sync-samples`, or `--e2e` to `pnpm ship` when changing `migrations/`, `public/samples/`, or when you want a pre-deploy local Playwright smoke pass.

## CI/CD & Verification

- **`deploy/check.sh` (`pnpm check`)**: Shared 2-phase parallel verifier running `baml check && baml test`, `biome check .`, `tsc --noEmit`, `vite build`, `vitest run` across Node and `workerd`, and `scripts/check-bundle-size.ts` (enforcing <= 85 KiB gzip JS, <= 20 KiB gzip CSS, <= 1536 KiB samples, <= 8.5 MiB gzip Worker when `--require-worker` is passed).
- **`.github/workflows/ci.yml`**: Concurrency-cancelled PR/main workflow running two parallel jobs from t=0 with cached `pnpm` and BAML `0.26.0`:
  - `check`: runs `sh deploy/check.sh --require-worker`.
  - `e2e`: builds client in parallel with local D1/fixture seeding and runs the Playwright smoke suite against local `wrangler dev` (`390×844`, `844×390`, `1280×800`) using preinstalled system Chrome on CI when present.
- **`.github/workflows/deploy.yml`**: Preview Worker upload (`wrangler versions upload --var BUILD_SHA:...`) on PRs when Cloudflare secrets are set; on `push` to `main`, skips cleanly in ~2s if live `/api/health` already reports `rev == github.sha`, otherwise runs changed-only D1 migrations / `deploy/sync-samples.sh`, deploys with `BUILD_SHA`, and verifies 8 consecutive edge polls (`0.5s` apart) via `deploy/verify-live.sh`.
