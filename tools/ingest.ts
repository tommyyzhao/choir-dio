/**
 * Checks and publishes the songs of one service. A workspace holds `songs/*.json`, and `manifest.json` with
 * their order and roles: {"songs": [{"file": "songs/x.json", "sortOrder": 1, "liturgicalRole": "Hymn"}]}.
 *
 *   bun run ingest verify <workspace>
 *   bun run ingest publish <workspace> --service "Advent 2" --date 2026-12-06 [--slug advent-2] [--current]
 *     [--url https://spchoir.tz.mt] [--token …]      else CHOIR_DIO_URL and ADMIN_PUBLISH_TOKEN
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { PublishPayload, SongScore } from "../src/shared/types.js";
import { validate } from "./rules.js";

export interface Song {
  file: string;
  role: string;
  score: SongScore;
}

const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

/** The songs in their order: those of the manifest, then any others by name. */
export function readSongs(dir: string): Song[] {
  const manifest = existsSync(join(dir, "manifest.json")) ? json(join(dir, "manifest.json")) : {};
  const listed: { file: string; sortOrder?: number; liturgicalRole?: string }[] =
    manifest.songs ?? [];
  const order = listed
    .map((song, i) => ({ ...song, at: song.sortOrder ?? i }))
    .sort((a, b) => a.at - b.at);
  const folder = existsSync(join(dir, "songs")) ? "songs/" : "";
  const found = readdirSync(join(dir, folder))
    .filter((name) => name.endsWith(".json") && !/^(manifest|page-|set)/.test(name))
    .map((name) => folder + name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const missing = order.find((s) => !found.includes(s.file));
  if (missing) throw new Error(`${dir}: the manifest names ${missing.file}, which is not there`);
  const files = new Set([...order.map((s) => s.file), ...found]);
  return [...files].map((file) => ({
    file,
    role: order.find((s) => s.file === file)?.liturgicalRole?.trim() || "Hymn",
    score: json(join(dir, file)),
  }));
}

/** What is wrong with the songs, a line each. Only the errors stop a song. */
export function faults(songs: Song[]) {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const { file, score } of songs) {
    try {
      for (const i of validate(score).issues) {
        const where = [
          i.part,
          i.measure_number && `bar ${i.measure_number}`,
          i.beat != null && `beat ${i.beat}`,
        ];
        const line = `${file}: ${[...where.filter(Boolean), i.code, i.message].join(" · ")}`;
        (i.severity === "Error" ? errors : warnings).push(line);
      }
    } catch (error) {
      errors.push(`${file}: ${(error as Error).message}`);
    }
  }
  const slugs = songs.map((s) => s.score.slug);
  for (const slug of new Set(slugs.filter((s, i) => slugs.indexOf(s) < i)))
    errors.push(`${slug}: twice`);
  return { errors, warnings };
}

/** Singers only get songs that match a second reading of the printed page (see page-check.py). */
export function unchecked(dir: string, songs: Song[]): string[] {
  const at = join(dir, "page-check.json");
  const report: Record<string, { sha256: string; open: string[] }> = existsSync(at) ? json(at) : {};
  return songs.flatMap(({ file, score: { slug } }) => {
    const sha = new Bun.CryptoHasher("sha256").update(readFileSync(join(dir, file))).digest("hex");
    const entry = report[slug];
    if (entry?.sha256 !== sha) return [`${slug}: not checked since its last edit`];
    return entry.open.map((difference) => `${slug}: ${difference}`);
  });
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      ...{ service: { type: "string" }, date: { type: "string" }, slug: { type: "string" } },
      ...{ url: { type: "string" }, token: { type: "string" }, current: { type: "boolean" } },
    },
  });
  const [command, dir] = positionals;
  if (!dir || !["verify", "publish"].includes(command ?? "")) {
    throw new Error("Usage: ingest verify|publish <workspace>, see tools/ingest.ts");
  }
  const songs = readSongs(dir);
  const { errors, warnings } = faults(songs);
  if (command === "verify") for (const line of warnings) console.log(`warning  ${line}`);
  for (const line of errors) console.error(`error    ${line}`);
  console.log(`${songs.length} songs, ${errors.length} errors, ${warnings.length} warnings`);
  if (errors.length || !songs.length) process.exit(1);
  if (command === "verify") return;

  const url = values.url ?? process.env.CHOIR_DIO_URL;
  const token = values.token ?? process.env.ADMIN_PUBLISH_TOKEN;
  if (!values.service || !values.date || !url || !token) {
    throw new Error("publish needs --service, --date, --url and --token");
  }
  const local = ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
  const open = local ? [] : unchecked(dir, songs);
  if (open.length) {
    throw new Error(
      `Run python3 tools/page-check.py ${dir}. These do not match their page:\n${open.join("\n")}`,
    );
  }
  const name = (values.slug ?? values.service).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const set: PublishPayload = {
    service_slug: name.replace(/^-|-$/g, ""),
    service_label: values.service,
    service_date: values.date,
    make_current: values.current,
    songs: songs.map(({ role, score }) => ({ role, score })),
  };
  const answer = await fetch(new URL("/api/admin/publish", url), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(set),
  });
  const said = await answer.text();
  if (!answer.ok) throw new Error(`Not published (${answer.status}): ${said}`);
  console.log(`Published ${set.service_slug} to ${url}: ${said}`);
}

if (import.meta.main) {
  await main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
