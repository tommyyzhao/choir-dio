# choir-dio

A portrait-first mobile rehearsal companion for SATB church singing—open Sunday’s link, pick your voice part, hold your line against the harmony, and get calm real-time pitch feedback with zero login friction.

## Architecture

- **Frontend PWA (`rust/app/`, `src/web/`)**: one Rust/WASM program holds the state, writes the page as HTML, engraves the sheet music, draws the pitch view and plans playback and scoring. `src/web/host.ts` passes it what the singer does and carries out its orders. Two more WASM modules run in `AudioWorklet`s: the instruments (`dsp/mixer.rs`) and the pitch detector (`dsp/yin.rs`). `bun run rules:build` rebuilds `src/web/app.wasm` (needs `nightly-2026-08-15` with `rust-src`, and `wasm-opt`). `test/app` compares it with the TypeScript it replaced (`test/reference/`).
- **Edge API (`src/worker/`)**: Hono on Cloudflare Workers (`workerd` + `nodejs_compat`), serving static PWA assets via Workers Static Assets, relational state in Cloudflare D1 (`DB`), and immutable versioned `SongScore` JSON + audio samples in Cloudflare R2 (`BUCKET`).
- **BAML Single Source of Truth (`baml_src/`)**:
  - `schema.baml` — Canonical domain contracts (`SongScore`, `ServiceSet`, `PracticeRunInput`, `RecapSummary`, `HomePulse`, `ValidationReport`).
  - `validation.baml` — Deterministic musical invariant checks (beat sums, pickup/anacrusis alignment, SATB tessitura ranges & crossings, loop seams, syllable counts, plus `ParseAndValidateSongScore` via `baml.sap.parse`).
  - `recap.baml` — Pure deterministic scoring (octave-equivalent cents delta, phrase heatmap, weakest phrase selection, personal-best delta, Community Pulse rollup, archive search).
  - `ingest.baml` — Typed multimodal LLM extraction & repair specs (`ExtractHymnPage`, `RepairHymnScore`).
  - `tests.baml` — Native `baml test` suite.
  - `baml generate` emits the typed Node SDK (`src/gen/baml-node`) for the `choir-ingest` CLI and the tests, wrapped behind `src/shared/baml-node.ts`.
- **Server rules in Rust (`rust/`)**: `bun run rules:build` compiles validation, recap and search to `src/worker/rules.wasm`. `test/rules.node.test.ts` checks every answer against BAML, so change both together.

## Pitch feedback benchmarks

The [measurement guide](tools/pitch-bench/README.md) covers synthetic noise, annotated singing, browser timing, rebuilding the Rust detector and an optional local microphone check. For a private six-note practice and retention pilot, run `bun run bench:pitch:pilot` and open [the local study](http://127.0.0.1:46149/).

## Local Development

### Prerequisites

- [Bun](https://bun.sh) 1.3+
- [BAML CLI](https://boundaryml.com) toolchain `0.26.0`
- `ffmpeg` (for the singing benchmark, or with `uv` on macOS to rebuild `public/samples/`) and `pdftoppm` (`poppler`, only for PDF rendering in `choir-ingest prep`)

```bash
bun install
bun run baml:gen
bun run baml:check && bun run baml:test
bun run test
```

Build (`bun run samples:build` rebuilds the instruments from their source recordings):

```bash
bun run build
bun scripts/check-bundle-size.ts --client-only
```

Seed local Wrangler D1 + R2 with the public-domain golden fixtures (`fixtures/*.json`) and start local Worker dev:

```bash
bunx wrangler d1 migrations apply DB --local --force
bun run ingest publish fixtures --service "Advent 2" --date 2026-12-06 --current --local
bunx wrangler dev --local --port 8787
```

## Local PDF Ingestion & QA (`choir-ingest`)

Scanned hymnal PDFs stay strictly local (`.local/` and `*.pdf` are gitignored; zero server-side LLM API costs). Example workflow with `Advent 2.pdf`:

1. **Render 300 DPI PNG pages & T3 task bundle**:

   ```bash
   bun run ingest prep "$HOME/Downloads/Advent 2.pdf" --out .local/advent-2 --service "Advent 2"
   ```
2. **Transcribe & deterministically validate against BAML**:
   Run your local SOTA vision model against `.local/advent-2/T3_TASK.md` (or pass `--llm` during `prep` if `GEMINI_API_KEY` is set), then verify every measure, pickup, voice range, and syllable:

   ```bash
   bun run ingest verify .local/advent-2/songs --fix-hints
   ```
3. **60-second side-by-side PDF & live audio QA**:

   ```bash
   bun run ingest preview .local/advent-2
   ```
4. **Check the notes against the page**. Each page is read a second time by [homr](https://github.com/liebharc/homr) (needs `uv`) and compared in all four voices. Look at every difference on the page, then fix the song or write the reason in `page-accept.json`. Publishing to production refuses songs with open differences:

   ```bash
   python3 tools/choir-ingest/page-check.py .local/advent-2
   ```
5. **Publish validated scores**:

   ```bash
   # Local Wrangler dev:
   bun run ingest publish .local/advent-2 --service "Advent 2" --date 2026-12-06 --current --local

   # Production Cloudflare Worker:
   bun run ingest publish .local/advent-2 --service "Advent 2" --date 2026-12-06 --current \
     --url https://choir-dio.<your-subdomain>.workers.dev \
     --token "<ADMIN_PUBLISH_TOKEN>"
   ```

## Cloudflare $5/mo Deployment

Runs on Cloudflare Workers Paid ($5/mo for Workers + D1 + R2 + Static Assets, including BAML `workerd` WASM under the 10 MiB compressed Worker limit).

1. Provision D1 (`choir-dio-db`) and R2 (`choir-dio-assets`) idempotently:

   ```bash
   ./scripts/bootstrap-cf.sh
   ```
2. Put the printed `database_id` into `wrangler.jsonc`, then configure secrets (`ADMIN_PUBLISH_TOKEN`).
3. Ship a committed change directly from local checkout (`bun run ship`) or deploy via CI:

   ```bash
   bun run check   # parallel BAML + Biome + tsc + bun test + workerd tests + build + budgets
   bun run ship    # Refuses dirty tree; checks -> conditional migrate/R2 -> deploy -> push + 8-poll live check
   ```

   Pass `--migrate`, `--sync-samples`, or `--e2e` to `bun run ship` when changing `migrations/`, `public/samples/`, or when you want a pre-deploy local Playwright smoke pass.

## CI/CD & Verification

- **`deploy/check.ts` (`bun run check`)**: Shared parallel verifier running `baml check && baml test`, `biome check .`, `tsc --noEmit`, the client build, `bun test` (Node) and Vitest in `workerd`, and `scripts/check-bundle-size.ts` (enforcing <= 89 KiB gzip JS (88 main), <= 20 KiB gzip CSS, <= 1536 KiB samples, <= 8.5 MiB gzip Worker when `--require-worker` is passed).
- **`.github/workflows/ci.yml`**: Concurrency-cancelled PR/main workflow running two parallel jobs from t=0 with cached Bun and BAML `0.26.0`:
  - `check`: runs `bun deploy/check.ts --require-worker`.
  - `e2e`: builds client in parallel with local D1/fixture seeding and runs the Playwright smoke suite against local `wrangler dev` (`390×844`, `844×390`, `1280×800`) using preinstalled system Chrome on CI when present.
- **`.github/workflows/deploy.yml`**: Preview Worker upload (`wrangler versions upload --var BUILD_SHA:...`) on PRs when Cloudflare secrets are set; on `push` to `main`, skips cleanly in ~2s if live `/api/health` already reports `rev == github.sha`, otherwise runs changed-only D1 migrations / `deploy/sync-samples.ts`, deploys with `BUILD_SHA`, and verifies 8 consecutive edge polls (`0.5s` apart) via `deploy/verify-live.ts`.

## Recordings

- Piano: [Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) by Alexander Holm, CC BY 3.0.
- Organ: Bureå Church by Lars Palo, CC BY-SA 2.5 SE. The organ files in `public/samples/v2/organ` carry the same licence.

Each folder's `ATTRIBUTION.txt` lists the source and the changes made.
