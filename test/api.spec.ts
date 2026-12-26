import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import ifYeLoveMe from "../fixtures/if-ye-love-me.json" with { type: "json" };
import oCome from "../fixtures/o-come-o-come-emmanuel.json" with { type: "json" };
import oldHundredth from "../fixtures/old-hundredth.json" with { type: "json" };
import { serviceDay } from "../src/worker/index.js";
import { newServer } from "./server.js";

let server: Awaited<ReturnType<typeof newServer>>;
let env: { DB: D1Database; BUCKET: R2Bucket };
const day = (from: number) => serviceDay(new Date(Date.now() + from * 864e5));

// biome-ignore lint/suspicious/noExplicitAny: answers have many shapes
async function ask(path: string, body?: unknown, token = "local"): Promise<any> {
  const headers = { authorization: `Bearer ${token}` };
  const sent = body === undefined ? {} : { method: "POST", headers, body: JSON.stringify(body) };
  const answer = await server.fetch(path, sent);
  return {
    status: answer.status,
    cache: answer.headers.get("cache-control"),
    ...((await answer.json()) as object),
  };
}
const set = (more = {}) => ({
  service_slug: "advent-2",
  service_label: "Advent 2",
  service_date: day(3),
  songs: [
    { role: "Procession", score: oCome },
    { role: "Gradual", score: oldHundredth },
    { role: "Anthem", score: ifYeLoveMe },
  ],
  ...more,
});
const publish = (more = {}, token?: string) => ask("/api/admin/publish", set(more), token);
const run = (more = {}) => ({
  song_slug: oCome.slug,
  part: "Alto",
  mic_enabled: true,
  phrase_scores: [
    {
      phrase_index: 0,
      accuracy_pct: 90,
      voiced_frames: 10,
      in_pocket_frames: 9,
      mean_abs_cents: 12,
    },
    {
      phrase_index: 1,
      accuracy_pct: 50,
      voiced_frames: 10,
      in_pocket_frames: 5,
      mean_abs_cents: 40,
    },
    { phrase_index: 2, accuracy_pct: 0, voiced_frames: 0, in_pocket_frames: 0, mean_abs_cents: 0 },
  ],
  tempo_scale: 0.9,
  completed_at: "2026-12-24T10:00:00.000Z",
  anon_client_id: "singer",
  client_run_id: "run-1",
  ...more,
});

test.beforeAll(async () => {
  server = await newServer();
  await server.listen();
});
/** Nothing published yet. */
async function empty() {
  await server.reset();
  const worker = server.getWorker<typeof env>();
  await worker.applyD1Migrations("DB");
  env = await worker.getEnv();
}
test.afterAll(() => server.close());

test("answers before anything is published", async () => {
  await empty();
  expect(await ask("/api/health")).toMatchObject({ status: 200, ok: true });
  const home = await ask("/api/home");
  expect(home).toMatchObject({ service_set: null, pulse: { total_parts_rehearsed: 0 } });
  expect(home.pulse.by_part).toHaveLength(4);
  expect(await ask("/api/songs")).toMatchObject({ songs: [] });
  for (const path of [
    "/api/nothing",
    "/api/songs/none",
    "/api/songs/none?v=1",
    "/api/songs/..%2Fx",
  ]) {
    expect(await ask(path)).toMatchObject({ status: 404 });
  }
});

test("publishes only for the holder of the token, and only whole songs", async () => {
  await empty();
  expect((await publish({}, "wrong")).status).toBe(401);
  expect((await publish({}, "")).status).toBe(401);
  for (const bad of [
    { service_slug: "Advent 2" },
    { service_label: " " },
    { service_date: "Sunday" },
    { songs: [] },
    { songs: [{ role: "Hymn", score: { ...oCome, slug: "../x" } }] },
    { songs: [set().songs[0], set().songs[0]] },
    { songs: [{ role: "Hymn", score: { ...oCome, parts: {} } }] },
  ]) {
    expect((await publish(bad)).status).toBe(400);
  }
  expect((await ask("/api/songs")).songs).toEqual([]);
  expect((await env.BUCKET.list()).objects).toEqual([]);
});

test("shows a published service, and a correction at once under a new version", async () => {
  await empty();
  const first = await publish();
  expect(first).toMatchObject({ status: 200, ok: true });
  expect(first.songs[0]).toEqual({ slug: oCome.slug, version: 1 });
  const { service_set: home } = await ask("/api/home");
  expect(home).toMatchObject({ slug: "advent-2", label: "Advent 2", service_date: day(3) });
  expect(home.songs.map((s: Record<string, unknown>) => [s.liturgical_role, s.song_slug])).toEqual([
    ["Procession", oCome.slug],
    ["Gradual", oldHundredth.slug],
    ["Anthem", ifYeLoveMe.slug],
  ]);
  expect(home.songs[0].song).toMatchObject({
    title: oCome.title,
    tune_name: oCome.tune_name,
    version: 1,
  });

  await publish({ service_slug: "lent-1", service_label: "Lent 1", service_date: day(9) });
  const { songs } = await ask("/api/songs");
  expect(songs).toHaveLength(3);
  expect(songs[0]).toMatchObject({ version: 2, services: "Advent 2 · Lent 1" });

  for (const v of ["", "0", "01", "1e0", "1/../2", "9007199254740993"]) {
    expect((await ask(`/api/songs/${oCome.slug}?v=${v}`)).status).toBe(400);
  }
  const old = await ask(`/api/songs/${oCome.slug}?v=1`);
  expect(old).toMatchObject({
    status: 200,
    cache: "public, max-age=31536000, immutable",
    score: oCome,
  });
  const score = { ...oCome, title: "Corrected" };
  await publish({ songs: [{ role: "Hymn", score }] });
  expect((await ask(`/api/songs/${oCome.slug}`)).score.title).toBe("Corrected");
  expect((await ask(`/api/songs/${oCome.slug}?v=3`)).score.title).toBe("Corrected");
  expect((await ask("/api/home")).service_set.songs).toHaveLength(1);
});

test("chooses the next service, or the last if none is planned", async () => {
  await empty();
  const label = async () => (await ask("/api/home")).service_set.label;
  await publish({ service_slug: "last", service_label: "Last", service_date: day(-2) });
  await publish({ service_slug: "old", service_label: "Old", service_date: day(-20) });
  expect(await label()).toBe("Last");
  await publish({ service_slug: "far", service_label: "Far", service_date: day(9) });
  await publish({ service_slug: "next", service_label: "Next", service_date: day(0) });
  expect(await label()).toBe("Next");
});

test("keeps runs and counts them for the week", async () => {
  await empty();
  await publish();
  expect((await ask("/api/runs", run())).status).toBe(201);
  expect((await ask("/api/runs", run())).status).toBe(404); // the same run again
  expect(
    (await ask("/api/runs", run({ client_run_id: "", service_slug: "advent-2" }))).status,
  ).toBe(201);
  const quiet = { client_run_id: "run-3", mic_enabled: false, part: "Bass" };
  expect((await ask("/api/runs", run(quiet))).status).toBe(201);
  const { results } = await env.DB.prepare("SELECT * FROM practice_runs ORDER BY id").all();
  expect(results).toHaveLength(3);
  expect(results[0]).toMatchObject({ accuracy_pct: 70, weakest_phrase_idx: 1, tempo_scale: 0.9 });
  expect(results[2]).toMatchObject({
    accuracy_pct: null,
    phrase_scores_json: "[]",
    mic_enabled: 0,
  });
  const { pulse } = await ask("/api/home");
  expect(pulse).toMatchObject({ service_label: "Advent 2", total_parts_rehearsed: 3 });
  expect(pulse.by_part).toContainEqual({ part: "Alto", count: 2 });

  for (const bad of [
    { part: "Baritone" },
    { anon_client_id: "" },
    { tempo_scale: -1 },
    { phrase_scores: [{ phrase_index: "x" }] },
    { phrase_scores: [null] },
  ]) {
    expect((await ask("/api/runs", run(bad))).status).toBe(400);
  }
  expect((await ask("/api/runs", run({ song_slug: "none", client_run_id: "" }))).status).toBe(404);
});

test("a failed weekly count leaves the run free to retry", async () => {
  await empty();
  await publish();
  await env.DB.prepare(
    "CREATE TRIGGER reject_count BEFORE INSERT ON service_pulse_cache BEGIN SELECT RAISE(ABORT, 'count unavailable'); END",
  ).run();
  expect((await ask("/api/runs", run())).status).toBe(500);
  await env.DB.prepare("DROP TRIGGER reject_count").run();
  expect((await ask("/api/runs", run())).status).toBe(201);
  expect((await ask("/api/home")).pulse.total_parts_rehearsed).toBe(1);
});

test("turns to the next service on Sunday evening in California", () => {
  expect(serviceDay(new Date("2026-12-07T01:59:00Z"))).toBe("2026-12-06");
  expect(serviceDay(new Date("2026-12-07T02:00:00Z"))).toBe("2026-12-07");
  expect(serviceDay(new Date("2026-12-08T07:59:00Z"))).toBe("2026-12-07");
  expect(serviceDay(new Date("2026-07-06T00:59:00Z"))).toBe("2026-07-05");
  expect(serviceDay(new Date("2026-07-06T01:00:00Z"))).toBe("2026-07-06");
  expect(serviceDay(new Date("2027-01-01T07:00:00Z"))).toBe("2026-12-31");
});

test("sends the page's files packed, and not again to those who have them", async () => {
  const [name = ""] = readdirSync("dist/client/assets").filter((f) => /^app-.*wasm$/.test(f));
  const plain = readFileSync(`dist/client/assets/${name}`);
  const get = (path: string, headers: Record<string, string>) => server.fetch(path, { headers });
  // The local server packs anew on the way out; `ship` looks at what Cloudflare sends.
  const zipped = await get(`/assets/${name}`, { "accept-encoding": "gzip, br" });
  expect(Object.fromEntries(zipped.headers)).toMatchObject({
    "content-type": "application/wasm",
    "cache-control": "public, max-age=31536000, immutable",
  });
  expect(Buffer.from(await zipped.arrayBuffer()).equals(plain)).toBe(true);
  const etag = zipped.headers.get("etag") ?? "";
  const again = { "accept-encoding": "br", "if-none-match": etag };
  expect((await get(`/assets/${name}`, again)).status).toBe(304);
  const old = await get(`/assets/${name}`, { "accept-encoding": "identity" });
  expect(old.headers.get("etag")).not.toBe(etag);
  const refused = await get(`/assets/${name}`, { "accept-encoding": "gzip, br;q=0" });
  expect(refused.headers.get("etag")).toBe(old.headers.get("etag"));
  expect(Buffer.from(await old.arrayBuffer()).equals(plain)).toBe(true);
  expect((await get("/assets/none.js", { "accept-encoding": "br" })).status).toBe(404);
});
