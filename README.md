# Choirdio

Practise your voice of Sunday's hymns: open the page, pick a voice, sing against the others, and see whether you are in tune. Nothing to install and no account.

[DESIGN.md](DESIGN.md) says how it should behave and why.

## Parts

| Where                    | What                                                                                                                                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rust/app`               | The page: one Rust program, compiled to WASM. It holds the state, writes the HTML, engraves the music, draws the pitch view, plans what is played and grades what is sung. |
| `rust/mixer`, `rust/yin` | Two more WASM modules, each on an audio thread: the instruments, and the pitch detector.                                                                                   |
| `rust/rules`             | The rules a song must keep to, used by `tools/ingest.ts` before anything is published.                                                                                     |
| `src/web`                | The little TypeScript around it: `host.ts` tells it what the singer does and carries out its orders, `sound.ts` runs the audio.                                            |
| `src/worker`             | The server, a Cloudflare Worker. Songs are JSON files in R2; services and practice counts are in D1.                                                                       |

The compiled `.wasm` files are checked in, so only changes to Rust need its tools: `bun run wasm` (Rust `nightly-2026-08-15` with `rust-src`, and `wasm-opt`). `bun run check` says when that was forgotten.

## Working on it

Needs [Bun](https://bun.sh) 1.3, Node and Rust 1.94 with the target `wasm32-unknown-unknown`.

```sh
bun install
bun run dev      # http://127.0.0.1:8787
bun run ingest publish fixtures --service "Advent 2" --date 2026-12-06 --url http://127.0.0.1:8787 --token local
bun run check    # everything but the browser tests
bun run e2e      # browser tests, with a server and data of their own
bun run ship     # from the committed main: both of these, migrate, deploy, push, wait until it is live
```

`test/app` rehearses the example songs at random and compares every answer with the last accepted run. After a change on purpose, look at it on the screen, then run `STEADY=accept bun test ./test/app`. Nothing runs on GitHub by itself; its Deploy button does the same as `bun run ship`.

Each check adds its times to `.local/check/times.jsonl` and leaves a picture of the last run, `trace.json`, for [Perfetto](https://ui.perfetto.dev). It says so when one uses more of the processor than planned in `deploy/check.ts`.

## Adding a service

Scanned pages and finished songs stay in `.local`, which git ignores.

1. `mkdir -p .local/advent-2/pages && pdftoppm -png -r 300 "Advent 2.pdf" .local/advent-2/pages/page`
2. Write each song as `.local/advent-2/songs/<slug>.json` (`SongScore` in `src/shared/types.ts`), and `manifest.json` with their pages, order and roles.
3. `bun run ingest verify .local/advent-2` checks bars, ranges, phrases and words.
4. `python3 tools/page-check.py .local/advent-2` reads the pages a second time with [homr](https://github.com/liebharc/homr) (needs `uv`) and compares every note. Look at each difference on the page, then fix the song or give the reason in `page-accept.json`. Songs with open differences cannot be published.
5. Publish to the local server and listen. Then `bun run ingest publish .local/advent-2 --service "Advent 2" --date 2026-12-06`, with `CHOIR_DIO_URL` and `ADMIN_PUBLISH_TOKEN` in `.env.local`.

## Recordings

- Piano: [Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) by Alexander Holm, CC BY 3.0.
- Organ: Bureå Church by Lars Palo, CC BY-SA 2.5 SE. The organ files in `public/samples/v2/organ` carry the same licence.

Each folder's `ATTRIBUTION.txt` lists the source and the changes made; `uv run scripts/build-samples.py` makes them.
