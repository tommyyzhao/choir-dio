import type { PublishPayload } from "../shared/types.js";

interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS: Fetcher;
  ADMIN_PUBLISH_TOKEN?: string;
  BUILD_SHA?: string;
}

const PARTS = ["Soprano", "Alto", "Tenor", "Bass"];
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FRESH = "public, max-age=0, s-maxage=60";
const FOREVER = "public, max-age=31536000, immutable";
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** The next service; if none is planned, the last one. */
const THIS_SUNDAY = `COALESCE(
  (SELECT id FROM service_sets WHERE service_date >= ?1
   ORDER BY service_date, id DESC LIMIT 1),
  (SELECT id FROM service_sets ORDER BY service_date DESC, id DESC LIMIT 1))`;

const SONG = `json_object('slug', s.slug, 'title', s.title, 'tune_name', s.tune_name,
  'composer', s.composer, 'default_bpm', s.default_bpm, 'version', s.version`;

class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const need: (ok: unknown, message: string, status?: number) => asserts ok = (
  ok,
  message,
  status = 400,
) => {
  if (!ok) throw new Refusal(status, message);
};

const json = (body: unknown, status = 200, cache = "no-store") =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache },
  });

// The types of the browser, loaded for the page, hide this one.
const edge = () => (caches as unknown as { default: Cache }).default;
const key = (name: string) => new Request(`https://cache.choir-dio.internal/v3/${name}`);

/** Answers from the nearest data centre when it can. */
async function cached(
  ctx: ExecutionContext,
  name: string,
  keep: string,
  make: () => Promise<string>,
) {
  const hit = await edge().match(key(name));
  if (hit) return hit;
  const answer = json(await make(), 200, keep);
  ctx.waitUntil(edge().put(key(name), answer.clone()));
  return answer;
}

/** Today in the parish. On Sundays from 6 pm it is tomorrow, so the next service shows. */
export function serviceDay(now: Date): string {
  const day = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  if (day.getDay() === 0 && day.getHours() >= 18) day.setDate(day.getDate() + 1);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}

async function home(db: D1Database, today: string): Promise<string> {
  const [sets, songs, pulse] = await db.batch<Record<string, string>>([
    db
      .prepare(`SELECT slug, label, service_date FROM service_sets WHERE id = ${THIS_SUNDAY}`)
      .bind(today),
    db
      .prepare(
        `SELECT s.slug AS song_slug, x.sort_order, x.liturgical_role, ${SONG}) AS song
         FROM service_set_songs x JOIN songs s ON s.id = x.song_id
         WHERE x.service_set_id = ${THIS_SUNDAY} ORDER BY x.sort_order`,
      )
      .bind(today),
    db
      .prepare(
        `SELECT part, practice_count AS count FROM service_pulse_cache WHERE service_set_id = ${THIS_SUNDAY}`,
      )
      .bind(today),
  ]);
  const set = sets?.results[0] as { label: string } | undefined;
  const counts = (pulse?.results ?? []) as unknown as { part: string; count: number }[];
  return JSON.stringify({
    service_set: set
      ? {
          ...set,
          songs: songs?.results.map((row) => ({ ...row, song: JSON.parse(row.song ?? "null") })),
        }
      : null,
    pulse: {
      service_label: set?.label ?? "This Sunday",
      total_parts_rehearsed: counts.reduce((sum, c) => sum + c.count, 0),
      by_part: PARTS.map((part) => counts.find((c) => c.part === part) ?? { part, count: 0 }),
    },
  });
}

async function library(db: D1Database): Promise<string> {
  const { results } = await db
    .prepare(
      `SELECT ${SONG}, 'services', (SELECT GROUP_CONCAT(label, ' · ') FROM
         (SELECT c.label FROM service_set_songs x JOIN service_sets c ON c.id = x.service_set_id
          WHERE x.song_id = s.id ORDER BY c.service_date))) AS song
       FROM songs s ORDER BY s.title`,
    )
    .all<{ song: string }>();
  return `{"songs":[${results.map((r) => r.song).join()}]}`;
}

/** With `?v=` the answer never changes. Without it, the newest version is looked up. */
async function song(env: Env, slug: string, v: string | null): Promise<string> {
  const version =
    v ??
    (await env.DB.prepare("SELECT version FROM songs WHERE slug = ?").bind(slug).first("version"));
  const file = version && (await env.BUCKET.get(`songs/${slug}/v${Number(version)}.json`));
  need(file, `Song not found: ${slug}`, 404);
  return `{"score":${await file.text()}}`;
}

async function saveRun(env: Env, body: Record<string, unknown>, today: string): Promise<void> {
  const text = (name: string) => (typeof body[name] === "string" ? body[name].trim() : "");
  const [who, slug, part] = [text("anon_client_id"), text("song_slug"), text("part")];
  const tempo = typeof body.tempo_scale === "number" ? body.tempo_scale : 1;
  need(who && who.length <= 128, "anon_client_id is required");
  need(PARTS.includes(part), "part must be one of Soprano, Alto, Tenor, Bass");
  need(tempo >= 0 && tempo <= 100, "tempo_scale must be between 0 and 100");
  const heard = body.mic_enabled === true;
  const given = heard && Array.isArray(body.phrase_scores) ? body.phrase_scores : [];
  need(given.length <= 1000, "Too many phrase_scores");
  const scores = given.map((p: Record<string, unknown> | null) => {
    const names = [
      "phrase_index",
      "accuracy_pct",
      "voiced_frames",
      "in_pocket_frames",
      "mean_abs_cents",
    ];
    const numbers = names.map((name) => [name, Number(p?.[name])] as const);
    need(
      numbers.every(([, n]) => Number.isFinite(n)),
      "Invalid phrase_scores",
    );
    return Object.fromEntries(numbers) as Record<string, number>;
  });
  const sum = (name: string) => scores.reduce((all, s) => all + (s[name] as number), 0);
  const voiced = sum("voiced_frames");
  const weakest = scores
    .filter((s) => (s.voiced_frames as number) > 0)
    .sort((a, b) => (a.accuracy_pct as number) - (b.accuracy_pct as number))[0];

  const insert = env.DB.prepare(
    `INSERT OR IGNORE INTO practice_runs (anon_client_id, song_id, part, mic_enabled, accuracy_pct,
       phrase_scores_json, weakest_phrase_idx, tempo_scale, completed_at, client_run_id)
     SELECT ?1, id, ?3, ?4, ?5, ?6, ?7, ?8, COALESCE(NULLIF(?9, ''), ${NOW}), NULLIF(?10, '')
     FROM songs WHERE slug = ?2 RETURNING song_id`,
  ).bind(
    ...[who, slug, part, Number(heard)],
    ...[heard ? Math.round((sum("in_pocket_frames") * 1000) / (voiced || 1)) / 10 : null],
    ...[JSON.stringify(scores), weakest?.phrase_index ?? null, tempo],
    ...[text("completed_at").slice(0, 40), text("client_run_id").slice(0, 128)],
  );

  // SQLite changes() counts the preceding insert in this transaction. A retry or an
  // unknown song inserts nothing, and a failed count rolls the run back with it.
  const count = env.DB.prepare(
    `INSERT INTO service_pulse_cache (service_set_id, part, practice_count)
     SELECT id, ?2, 1 FROM service_sets
     WHERE changes() = 1 AND id = CASE WHEN ?3 = '' THEN ${THIS_SUNDAY}
       ELSE (SELECT id FROM service_sets WHERE slug = ?3) END
     ON CONFLICT(service_set_id, part) DO UPDATE SET practice_count = practice_count + 1, updated_at = ${NOW}`,
  ).bind(today, part, text("service_slug"));
  const [saved] = await env.DB.batch([insert, count]);
  need(saved?.results.length, `Unknown song, or run already saved: ${slug}`, 404);
}

async function allowed(request: Request, env: Env): Promise<void> {
  // Hashes, so that the time a comparison takes tells nothing about the token.
  const digest = async (text: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).join();
  need(env.ADMIN_PUBLISH_TOKEN, "ADMIN_PUBLISH_TOKEN is not configured", 503);
  const given = await digest(request.headers.get("authorization") ?? "");
  const wanted = await digest(`Bearer ${env.ADMIN_PUBLISH_TOKEN.trim()}`);
  need(given === wanted, "Invalid publish token", 401);
}

/** The scores were checked against the music rules by `tools/ingest.ts`, the only publisher. */
async function publish(env: Env, set: PublishPayload) {
  need(SLUG.test(set.service_slug), "service_slug must be lowercase kebab-case");
  need(set.service_label?.trim(), "service_label is required");
  need(/^\d{4}-\d{2}-\d{2}$/.test(set.service_date), "service_date must be YYYY-MM-DD");
  need(Array.isArray(set.songs) && set.songs.length > 0, "songs are required");
  const slugs = set.songs.map(({ score }) => score?.slug);
  need(
    slugs.every((s) => SLUG.test(s)) && new Set(slugs).size === slugs.length,
    "Bad or repeated song slug",
  );
  for (const { score } of set.songs) {
    const whole = PARTS.every((p) => Array.isArray(score.parts?.[p as "Bass"]));
    need(whole && score.phrases?.length && score.verses, `Not a score: ${score.slug}`);
  }

  const { results } = await env.DB.prepare(
    "SELECT slug, version FROM songs WHERE slug IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(slugs))
    .all<{ slug: string; version: number }>();
  const songs = set.songs.map(({ role, score }, i) => {
    const version = (results.find((r) => r.slug === score.slug)?.version ?? 0) + 1;
    const { parts, verses, phrases, ...about } = score;
    const file = `songs/${score.slug}/v${version}.json`;
    return {
      ...about,
      version,
      file,
      role,
      order: i + 1,
      verses: verses.length,
      phrases: phrases.length,
    };
  });
  await Promise.all(
    set.songs.map(({ score }, i) =>
      env.BUCKET.put(songs[i]?.file as string, JSON.stringify(score)),
    ),
  );

  const list = JSON.stringify(songs);
  const columns =
    "title tune_name composer key_tonic_pc mode default_bpm is_strophic lyrics_enabled".split(" ");
  const counted = "version has_lyrics verse_count phrase_count r2_key updated_at".split(" ");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO service_sets (slug, label, service_date) VALUES (?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET label = excluded.label, service_date = excluded.service_date,
         updated_at = ${NOW}`,
    ).bind(set.service_slug, set.service_label.trim(), set.service_date),
    env.DB.prepare(
      `INSERT INTO songs (slug, ${[...columns, ...counted].join()})
       SELECT value->>'slug', ${columns.map((c) => `value->>'${c}'`).join()}, value->>'version',
         value->>'verses' > 0, value->>'verses', value->>'phrases', value->>'file', ${NOW}
       FROM json_each(?) WHERE true
       ON CONFLICT(slug) DO UPDATE SET ${[...columns, ...counted].map((c) => `${c} = excluded.${c}`).join()}`,
    ).bind(list),
    env.DB.prepare(
      "DELETE FROM service_set_songs WHERE service_set_id = (SELECT id FROM service_sets WHERE slug = ?)",
    ).bind(set.service_slug),
    env.DB.prepare(
      `INSERT INTO service_set_songs (service_set_id, song_id, sort_order, liturgical_role)
       SELECT c.id, s.id, value->>'order', value->>'role'
       FROM json_each(?) JOIN songs s ON s.slug = value->>'slug' JOIN service_sets c ON c.slug = ?`,
    ).bind(list, set.service_slug),
  ]);
  return { ok: true, songs: songs.map(({ slug, version }) => ({ slug, version })) };
}

const TYPES: Record<string, string> = {
  wasm: "application/wasm",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};

/** A file of the page as the build packed it, a sixth smaller than Cloudflare would on the way. */
async function packed(request: Request, env: Env, path: string): Promise<Response> {
  const type = TYPES[path.slice(path.lastIndexOf(".") + 1)];
  // Cloudflare rewrites the header, and keeps what the browser said apart.
  const takes = request.cf?.clientAcceptEncoding ?? request.headers.get("accept-encoding");
  const br = String(takes)
    .split(",")
    .find((item) => /^\s*br\s*(;|$)/i.test(item));
  if (!type || !br || /;\s*q\s*=\s*0(?:\.0*)?\s*$/i.test(br)) return env.ASSETS.fetch(request);
  const file = await env.ASSETS.fetch(new Request(new URL(`${path}.br`, request.url), request));
  const headers = new Headers(file.headers); // with the ETag, so a file it has is not sent again
  if (file.status !== 200 && file.status !== 304) return env.ASSETS.fetch(request);
  headers.set("content-encoding", "br");
  headers.set("content-type", type);
  headers.set("vary", "accept-encoding");
  return new Response(file.body, { status: file.status, headers, encodeBody: "manual" });
}

async function answer(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname: path, searchParams } = new URL(request.url);

  const body = async () => {
    const given = await request.json().catch(() => null);
    need(given && typeof given === "object", "Invalid JSON");
    return given;
  };
  const forget = (...names: string[]) =>
    ctx.waitUntil(Promise.all(names.map((name) => edge().delete(key(name)))));

  switch (`${request.method} ${path}`) {
    case "GET /api/health": {
      const stores = [env.DB.prepare("SELECT 1").first(), env.BUCKET.head("health")];
      const ok = (await Promise.allSettled(stores)).every((s) => s.status === "fulfilled");
      return json({ ok, rev: env.BUILD_SHA }, ok ? 200 : 503);
    }
    case "GET /api/home": {
      const today = serviceDay(new Date());
      return cached(ctx, `home/${today}`, FRESH, () => home(env.DB, today));
    }
    case "GET /api/songs":
      return cached(ctx, "songs", FRESH, () => library(env.DB));
    case "POST /api/runs": {
      const today = serviceDay(new Date());
      await saveRun(env, (await body()) as Record<string, unknown>, today);
      forget(`home/${today}`);
      return json({ ok: true }, 201);
    }
    case "POST /api/admin/publish": {
      await allowed(request, env);
      const done = await publish(env, (await body()) as PublishPayload);
      forget(
        `home/${serviceDay(new Date())}`,
        "songs",
        ...done.songs.map((s) => `song/${s.slug}/null`),
      );
      return json(done);
    }
  }
  const slug = request.method === "GET" && path.startsWith("/api/songs/") && path.slice(11);
  if (slug && SLUG.test(slug)) {
    const v = searchParams.get("v");
    // Only canonical versions belong in immutable cache keys.
    need(
      v === null || (/^[1-9]\d*$/.test(v) && Number.isSafeInteger(Number(v))),
      "Invalid version",
    );
    return cached(ctx, `song/${slug}/${v}`, v ? FOREVER : FRESH, () => song(env, slug, v));
  }
  if (path.startsWith("/assets/")) return packed(request, env, path);
  // Other files were served before this program ran. Every other address without a dot is the page.
  need(!/^\/(api|samples)\/|\./.test(path), "Not found", 404);
  return env.ASSETS.fetch(new URL("/", request.url));
}

export default {
  async fetch(request, env, ctx) {
    try {
      return await answer(request, env, ctx);
    } catch (error) {
      if (error instanceof Refusal) return json({ error: error.message }, error.status);
      console.error(error);
      return json({ error: "Internal server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
