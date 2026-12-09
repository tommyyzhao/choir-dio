import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, extname, join, relative } from "node:path";
import type { SongScore, ValidationReport } from "../../src/shared/baml.js";
import { bamlNode } from "../../src/shared/baml-node.js";
import {
  discoverIngestWorkspace,
  type PrepManifest,
  type PrepSongEntry,
  parseAndValidateText,
  readManifest,
  resolveSafeChildPath,
  slugify,
  titleFromFilename,
  writeManifest,
} from "./workspace.js";

export interface PreviewOptions {
  dir: string;
  port?: number;
  host?: string;
}

export interface PreviewServerHandle {
  server: Server;
  url: string;
  port: number;
  close: () => Promise<void>;
}

interface SongQaSnapshot {
  file: string;
  slug: string;
  title: string;
  liturgicalRole: string;
  sortOrder: number;
  approved: boolean;
  approvedAt: string | null;
  pageNumber: number | null;
  score: SongScore | null;
  raw: string;
  report: ValidationReport;
}

const MAX_BODY_BYTES = 5 * 1024 * 1024;

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(html);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(buf);
  }

  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) {
    throw new HttpError(400, "Empty JSON request body");
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new HttpError(400, "Expected JSON object body");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "Invalid JSON request body");
  }
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function buildDefaultManifest(rootDir: string, pages: string[]): PrepManifest {
  const label = titleFromFilename(rootDir);
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    serviceLabel: label,
    serviceSlug: slugify(label),
    sourcePdf: "",
    dpi: 300,
    pagesDir: "pages",
    songsDir: "songs",
    pages: pages.map((file, idx) => ({
      pageNumber: idx + 1,
      file: `pages/${file}`,
      songSlugs: [],
    })),
    songs: [],
  };
}

function findManifestEntry(
  manifest: PrepManifest | null,
  relFile: string,
  slug: string | null,
): PrepSongEntry | null {
  if (!manifest) return null;
  return (
    manifest.songs.find((entry) => entry.file === relFile) ??
    (slug ? manifest.songs.find((entry) => entry.slug === slug) : undefined) ??
    null
  );
}

async function buildQaState(dir: string) {
  const workspace = await discoverIngestWorkspace(dir, { allowRawText: false });
  const songs: SongQaSnapshot[] = [];

  for (let idx = 0; idx < workspace.songs.length; idx += 1) {
    const songFile = workspace.songs[idx];
    if (!songFile) continue;
    const raw = await readFile(songFile.absPath, "utf8");
    const parsed = await parseAndValidateText(raw);
    const slug = parsed.score?.slug ?? basename(songFile.relPath, ".json");
    const entry =
      songFile.manifestEntry ?? findManifestEntry(workspace.manifest, songFile.relPath, slug);

    songs.push({
      file: songFile.relPath,
      slug,
      title: parsed.score?.title ?? slug,
      liturgicalRole: entry?.liturgicalRole ?? "Hymn",
      sortOrder: entry?.sortOrder ?? idx + 1,
      approved: Boolean(entry?.approved),
      approvedAt: entry?.approvedAt ?? null,
      pageNumber: entry?.pageNumber ?? null,
      score: parsed.score,
      raw,
      report: parsed.report,
    });
  }

  return {
    dir: workspace.rootDir,
    serviceLabel: workspace.manifest?.serviceLabel ?? titleFromFilename(workspace.rootDir),
    serviceSlug: workspace.manifest?.serviceSlug ?? slugify(basename(workspace.rootDir)),
    pages: workspace.pages,
    songs,
  };
}

async function validateScoreInput(
  body: Record<string, unknown>,
): Promise<{ score: SongScore | null; report: ValidationReport; parseFailed: boolean }> {
  if (typeof body.raw === "string") {
    return parseAndValidateText(body.raw);
  }
  const candidate =
    typeof body.score === "object" && body.score !== null && !Array.isArray(body.score)
      ? body.score
      : "parts" in body && "phrases" in body
        ? body
        : null;

  if (!candidate) {
    throw new HttpError(400, "Request must include `score` object or `raw` JSON/text string");
  }

  try {
    const score = candidate as SongScore;
    const report = await bamlNode.validateSongScore(score);
    return { score, report, parseFailed: false };
  } catch {
    return parseAndValidateText(JSON.stringify(candidate));
  }
}

async function resolveSaveTarget(
  dir: string,
  requestedFile: unknown,
  scoreSlug: string,
): Promise<{ absPath: string; relPath: string }> {
  const workspace = await discoverIngestWorkspace(dir, { allowRawText: false });

  if (typeof requestedFile === "string" && requestedFile.trim().length > 0) {
    const trimmed = requestedFile.trim().replaceAll("\\", "/");
    if (!trimmed.toLowerCase().endsWith(".json")) {
      throw new HttpError(400, "Saved song file must end with .json");
    }
    const hasSlash = trimmed.includes("/");
    const candidateRel =
      !hasSlash && workspace.songsDir !== workspace.rootDir ? `songs/${trimmed}` : trimmed;
    try {
      const absPath = resolveSafeChildPath(workspace.rootDir, candidateRel);
      return {
        absPath,
        relPath: relative(workspace.rootDir, absPath).replaceAll("\\", "/"),
      };
    } catch (err) {
      throw new HttpError(400, err instanceof Error ? err.message : "Invalid file path");
    }
  }

  const existing = workspace.songs.find((s) => basename(s.relPath, ".json") === slugify(scoreSlug));
  if (existing) {
    return { absPath: existing.absPath, relPath: existing.relPath };
  }

  const songsSubdirStat = await stat(join(workspace.rootDir, "songs")).catch(() => null);
  const relPath = songsSubdirStat?.isDirectory()
    ? `songs/${slugify(scoreSlug)}.json`
    : `${slugify(scoreSlug)}.json`;
  const absPath = resolveSafeChildPath(workspace.rootDir, relPath);
  return { absPath, relPath };
}

function upsertManifestSong(
  manifest: PrepManifest,
  patch: {
    file: string;
    slug: string;
    liturgicalRole?: string;
    pageNumber?: number | null;
    approved?: boolean;
    approvedAt?: string | null;
  },
): PrepManifest {
  const existingIdx = manifest.songs.findIndex(
    (entry) => entry.file === patch.file || entry.slug === patch.slug,
  );
  const previous = existingIdx >= 0 ? manifest.songs[existingIdx] : undefined;
  const nextEntry: PrepSongEntry = {
    slug: patch.slug,
    file: patch.file,
    sortOrder: previous?.sortOrder ?? manifest.songs.length + 1,
    liturgicalRole: patch.liturgicalRole ?? previous?.liturgicalRole ?? "Hymn",
    pageNumber:
      patch.pageNumber === null
        ? undefined
        : (patch.pageNumber ?? previous?.pageNumber ?? undefined),
    approved: patch.approved ?? previous?.approved ?? false,
    approvedAt: patch.approvedAt !== undefined ? patch.approvedAt : (previous?.approvedAt ?? null),
  };

  const nextSongs = [...manifest.songs];
  if (existingIdx >= 0) {
    nextSongs[existingIdx] = nextEntry;
  } else {
    nextSongs.push(nextEntry);
  }
  return { ...manifest, songs: nextSongs };
}

async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  dir: string,
  pathname: string,
): Promise<boolean> {
  if (req.method === "GET" && pathname === "/api/qa/state") {
    const state = await buildQaState(dir);
    sendJson(res, 200, state);
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qa/verify") {
    const body = await readJsonBody(req);
    const result = await validateScoreInput(body);
    sendJson(res, 200, {
      ok: result.report.is_valid,
      score: result.score,
      report: result.report,
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qa/save") {
    const body = await readJsonBody(req);
    const result = await validateScoreInput(body);
    if (result.parseFailed || !result.score) {
      sendJson(res, 400, {
        ok: false,
        saved: false,
        error: "Cannot save unparseable SongScore JSON",
        report: result.report,
      });
      return true;
    }

    const { absPath, relPath } = await resolveSaveTarget(dir, body.file, result.score.slug);
    await mkdir(join(absPath, ".."), { recursive: true });
    await writeFile(absPath, `${JSON.stringify(result.score, null, 2)}\n`, "utf8");

    const existingManifest = await readManifest(dir);
    const liturgicalRole =
      typeof body.liturgicalRole === "string" ? body.liturgicalRole.trim() : undefined;
    const pageNumber =
      typeof body.pageNumber === "number" && Number.isFinite(body.pageNumber)
        ? body.pageNumber
        : undefined;

    if (existingManifest || liturgicalRole || pageNumber !== undefined) {
      const workspace = await discoverIngestWorkspace(dir, { allowRawText: false });
      const manifest = existingManifest ?? buildDefaultManifest(dir, workspace.pages);
      const updated = upsertManifestSong(manifest, {
        file: relPath,
        slug: result.score.slug,
        liturgicalRole,
        pageNumber,
        approved: result.report.is_valid ? undefined : false,
        approvedAt: result.report.is_valid ? undefined : null,
      });
      await writeManifest(dir, updated);
    }

    sendJson(res, 200, {
      ok: result.report.is_valid,
      saved: true,
      file: relPath,
      slug: result.score.slug,
      score: result.score,
      report: result.report,
    });
    return true;
  }

  if (req.method === "POST" && pathname === "/api/qa/approve") {
    const body = await readJsonBody(req);
    const approved = typeof body.approved === "boolean" ? body.approved : true;
    const workspace = await discoverIngestWorkspace(dir, { allowRawText: false });
    const reqFile = typeof body.file === "string" ? body.file.trim().replaceAll("\\", "/") : null;
    const reqSlug = typeof body.slug === "string" ? body.slug.trim() : null;

    let target = reqFile
      ? (workspace.songs.find((s) => s.relPath === reqFile || basename(s.relPath) === reqFile) ??
        null)
      : null;

    if (!target && reqSlug) {
      for (const candidate of workspace.songs) {
        const raw = await readFile(candidate.absPath, "utf8");
        const parsed = await parseAndValidateText(raw);
        if (parsed.score?.slug === reqSlug || basename(candidate.relPath, ".json") === reqSlug) {
          target = candidate;
          break;
        }
      }
    }

    if (!target) {
      sendJson(res, 404, { ok: false, error: "Target song not found in QA workspace" });
      return true;
    }

    const raw = await readFile(target.absPath, "utf8");
    const parsed = await parseAndValidateText(raw);
    const report = parsed.score ? await bamlNode.validateSongScore(parsed.score) : parsed.report;
    const slug = parsed.score?.slug ?? basename(target.relPath, ".json");

    if (approved && (!report.is_valid || parsed.parseFailed)) {
      sendJson(res, 422, {
        ok: false,
        approved: false,
        error: "Cannot approve song with validation errors",
        file: target.relPath,
        slug,
        report,
      });
      return true;
    }

    const manifest = workspace.manifest ?? buildDefaultManifest(dir, workspace.pages);
    const approvedAt = approved ? new Date().toISOString() : null;
    const updated = upsertManifestSong(manifest, {
      file: target.relPath,
      slug,
      liturgicalRole:
        typeof body.liturgicalRole === "string" ? body.liturgicalRole.trim() : undefined,
      pageNumber: typeof body.pageNumber === "number" ? body.pageNumber : undefined,
      approved,
      approvedAt,
    });
    await writeManifest(dir, updated);

    sendJson(res, 200, {
      ok: true,
      approved,
      approvedAt,
      file: target.relPath,
      slug,
      report,
    });
    return true;
  }

  return false;
}

async function handlePageAssetRequest(
  res: ServerResponse,
  dir: string,
  pathname: string,
): Promise<boolean> {
  if (!pathname.startsWith("/pages/")) {
    return false;
  }
  const encodedName = pathname.slice("/pages/".length);
  let decodedName: string;
  try {
    decodedName = decodeURIComponent(encodedName);
  } catch {
    throw new HttpError(400, "Invalid page filename encoding");
  }

  if (
    !decodedName ||
    decodedName.includes("/") ||
    decodedName.includes("\\") ||
    decodedName.includes("..") ||
    decodedName.includes("\0") ||
    extname(decodedName).toLowerCase() !== ".png"
  ) {
    throw new HttpError(400, "Invalid page image filename");
  }

  const workspace = await discoverIngestWorkspace(dir, { allowRawText: false });
  const targetPath = resolveSafeChildPath(workspace.pagesDir, decodedName);
  const bytes = await readFile(targetPath).catch(() => null);
  if (!bytes) {
    throw new HttpError(404, `Page not found: ${decodedName}`);
  }

  res.writeHead(200, {
    "content-type": "image/png",
    "content-length": bytes.byteLength,
    "cache-control": "no-store",
  });
  res.end(bytes);
  return true;
}

function renderPreviewHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>choir-ingest QA Preview</title>
  <style>
    :root {
      --bg: #F9F7F2;
      --surface: #F1EDE4;
      --card: #FFFFFF;
      --ink: #1D2228;
      --muted: #5F6670;
      --border: #DDD5C7;
      --brass: #6D5A3E;
      --slate: #3B5B78;
      --sage: #2F7D57;
      --amber: #C68B2C;
      --coral: #C05D4D;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--ink);
      height: 100vh;
      display: flex;
      flex-direction: column;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .title-group { display: flex; align-items: center; gap: 10px; }
    .title-group h1 { margin: 0; font-size: 16px; font-weight: 700; }
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: #E7E1D4;
      color: var(--ink);
    }
    .pill.ok { background: #DFF0E6; color: var(--sage); }
    .pill.err { background: #F7E1DD; color: var(--coral); }
    .pill.warn { background: #F8ECD7; color: #966417; }
    main {
      flex: 1;
      display: grid;
      grid-template-columns: 1fr 1.15fr;
      min-height: 0;
    }
    @media (max-width: 960px) {
      main { grid-template-columns: 1fr; overflow-y: auto; }
    }
    .pane {
      display: flex;
      flex-direction: column;
      min-height: 0;
      border-right: 1px solid var(--border);
    }
    .pane:last-child { border-right: none; }
    .toolbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    button, select, input {
      font: inherit;
      font-size: 13px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--ink);
    }
    button { cursor: pointer; font-weight: 600; }
    button.primary { background: var(--slate); color: #fff; border-color: var(--slate); }
    button.approve { background: var(--sage); color: #fff; border-color: var(--sage); }
    button.active { background: var(--brass); color: #fff; border-color: var(--brass); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .pdf-stage {
      flex: 1;
      overflow: auto;
      padding: 12px;
      background: #EAE4D7;
      display: flex;
      justify-content: center;
      align-items: flex-start;
    }
    .pdf-stage img {
      max-width: 100%;
      height: auto;
      background: #fff;
      box-shadow: 0 2px 12px rgba(0,0,0,0.12);
      border-radius: 4px;
    }
    .pdf-stage.zoom-full img { max-width: none; width: 1200px; }
    .qa-scroll {
      flex: 1;
      overflow-y: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .card h2 { margin: 0; font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
    .row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .meta-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 8px;
    }
    label.field { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); }
    label.field input, label.field select { width: 100%; color: var(--ink); }
    .status-strip {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--surface);
      font-size: 13px;
      gap: 10px;
      flex-wrap: wrap;
    }
    .jump-strip { display: flex; flex-wrap: wrap; gap: 5px; max-height: 82px; overflow-y: auto; }
    .jump-chip { padding: 4px 8px; font-size: 12px; }
    textarea#json-editor {
      width: 100%;
      min-height: 230px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      line-height: 1.45;
      padding: 10px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #FCFBF8;
      color: var(--ink);
      resize: vertical;
    }
    .issues { display: flex; flex-direction: column; gap: 6px; max-height: 170px; overflow-y: auto; }
    .issue {
      padding: 7px 10px;
      border-radius: 6px;
      font-size: 12px;
      border-left: 3px solid var(--coral);
      background: #FCF1EF;
      cursor: pointer;
    }
    .issue.Warning { border-left-color: var(--amber); background: #FCF6EA; }
    .empty { color: var(--muted); font-size: 13px; padding: 12px 0; }
  </style>
</head>
<body>
  <header>
    <div class="title-group">
      <h1>choir-ingest Side-by-Side QA</h1>
      <span id="service-pill" class="pill">Loading...</span>
      <span id="approval-pill" class="pill">Unapproved</span>
      <span id="validation-pill" class="pill">Validating...</span>
    </div>
    <div class="row">
      <select id="song-select" aria-label="Select song"></select>
      <button id="btn-verify" type="button">Verify</button>
      <button id="btn-save" class="primary" type="button">Save</button>
      <button id="btn-approve" class="approve" type="button">Approve</button>
    </div>
  </header>

  <main>
    <section class="pane" aria-label="Scanned PDF Page">
      <div class="toolbar">
        <button id="page-prev" type="button">Prev Page</button>
        <select id="page-select" aria-label="Select PDF page"></select>
        <button id="page-next" type="button">Next Page</button>
        <button id="page-zoom" type="button">Zoom 100%</button>
      </div>
      <div id="pdf-stage" class="pdf-stage">
        <div id="pdf-empty" class="empty">No scanned PDF pages in this directory.</div>
        <img id="page-img" alt="Scanned hymnal page" style="display:none" />
      </div>
    </section>

    <section class="pane" aria-label="Live Audition and Score Editor">
      <div class="qa-scroll">
        <div class="card">
          <h2>Live SATB Audition</h2>
          <div class="row">
            <button id="btn-play" class="primary" type="button">Play</button>
            <button id="btn-stop" type="button">Stop</button>
            <button id="btn-pitch" type="button">Pitch Cue</button>
            <label class="row" style="font-size:13px;">
              <input id="chk-countin" type="checkbox" checked /> 2-beat breath count-in
            </label>
            <label class="row" style="font-size:13px;">
              <input id="chk-loop" type="checkbox" /> Loop active phrase
            </label>
          </div>
          <div class="row">
            <span style="font-size:12px;color:var(--muted);">Timbre:</span>
            <button type="button" data-timbre="piano" class="active">Piano</button>
            <button type="button" data-timbre="organ">Church Organ</button>
            <span style="font-size:12px;color:var(--muted);margin-left:6px;">Tempo:</span>
            <select id="tempo-select" aria-label="Tempo scale">
              <option value="0.75">75%</option>
              <option value="0.85">85%</option>
              <option value="1" selected>100%</option>
              <option value="1.15">115%</option>
            </select>
          </div>
          <div class="row">
            <span style="font-size:12px;color:var(--muted);">My Part:</span>
            <button type="button" data-mypart="Soprano" class="active">S</button>
            <button type="button" data-mypart="Alto">A</button>
            <button type="button" data-mypart="Tenor">T</button>
            <button type="button" data-mypart="Bass">B</button>
            <span style="font-size:12px;color:var(--muted);margin-left:6px;">Guide:</span>
            <button type="button" data-guide="solo">Solo</button>
            <button type="button" data-guide="lead" class="active">Lead</button>
            <button type="button" data-guide="blend">Blend</button>
            <button type="button" data-guide="off">Off</button>
          </div>
          <div class="row">
            <span style="font-size:12px;color:var(--muted);">Voices:</span>
            <label><input type="checkbox" data-voice="Soprano" checked /> Soprano</label>
            <label><input type="checkbox" data-voice="Alto" checked /> Alto</label>
            <label><input type="checkbox" data-voice="Tenor" checked /> Tenor</label>
            <label><input type="checkbox" data-voice="Bass" checked /> Bass</label>
          </div>
          <div class="status-strip">
            <span id="playhead-readout">Beat 0.00 · Measure 0 · Stopped</span>
            <span id="lyric-readout" style="color:var(--brass);font-weight:600;">—</span>
          </div>
          <div id="phrase-jumps" class="jump-strip" aria-label="Phrase jump"></div>
          <div id="measure-jumps" class="jump-strip" aria-label="Measure jump"></div>
        </div>

        <div class="card">
          <h2>Metadata</h2>
          <div class="meta-grid">
            <label class="field">Title <input id="meta-title" type="text" /></label>
            <label class="field">Tune <input id="meta-tune" type="text" /></label>
            <label class="field">Composer <input id="meta-composer" type="text" /></label>
            <label class="field">Liturgical Role <input id="meta-role" type="text" /></label>
            <label class="field">Key Tonic (0-11) <input id="meta-tonic" type="number" min="0" max="11" /></label>
            <label class="field">Mode
              <select id="meta-mode">
                <option value="major">major</option>
                <option value="minor">minor</option>
                <option value="dorian">dorian</option>
                <option value="phrygian">phrygian</option>
                <option value="lydian">lydian</option>
                <option value="mixolydian">mixolydian</option>
                <option value="aeolian">aeolian</option>
              </select>
            </label>
            <label class="field">BPM <input id="meta-bpm" type="number" min="30" max="240" /></label>
            <label class="field">Pickup Beats <input id="meta-pickup" type="number" step="0.5" min="0" /></label>
          </div>
        </div>

        <div class="card">
          <h2>BAML Diagnostics & SongScore JSON</h2>
          <div id="issues-list" class="issues"></div>
          <textarea id="json-editor" spellcheck="false" aria-label="SongScore JSON editor"></textarea>
        </div>
      </div>
    </section>
  </main>

  <script>
    const PARTS = ["Soprano", "Alto", "Tenor", "Bass"];
    const state = {
      pages: [],
      songs: [],
      pageIdx: 0,
      songIdx: 0,
      timbre: "piano",
      myPart: "Soprano",
      guide: "lead",
      voices: { Soprano: true, Alto: true, Tenor: true, Bass: true },
      tempoScale: 1,
      countIn: true,
      loopPhrase: false,
      activePhraseIdx: 0,
      playBeat: 0,
      isPlaying: false,
      audioCtx: null,
      playTimer: null,
      rafId: null,
      playOriginSec: 0,
      playStartBeat: 0,
      countInBeats: 0,
      lastScheduledBeat: -1,
      activeNodes: []
    };

    const $ = (id) => document.getElementById(id);

    function currentSong() {
      return state.songs[state.songIdx] || null;
    }

    function parsedEditorScore() {
      try {
        return JSON.parse($("json-editor").value);
      } catch {
        return null;
      }
    }

    function midiToHz(midi) {
      return 440 * Math.pow(2, (midi - 69) / 12);
    }

    function ensureAudio() {
      if (!state.audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        state.audioCtx = new Ctx();
      }
      if (state.audioCtx.state === "suspended") {
        state.audioCtx.resume();
      }
      return state.audioCtx;
    }

    function partGain(part) {
      if (!state.voices[part]) return 0;
      if (state.guide === "off") return 0;
      if (state.guide === "solo") return part === state.myPart ? 0.35 : 0;
      if (state.guide === "lead") return part === state.myPart ? 0.34 : 0.11;
      return 0.2;
    }

    function scheduleClick(ctx, when, accent) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(accent ? 1120 : 840, when);
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.linearRampToValueAtTime(accent ? 0.16 : 0.1, when + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(when);
      osc.stop(when + 0.07);
      state.activeNodes.push(osc);
    }

    function scheduleNote(ctx, midi, startSec, durSec, level) {
      if (level <= 0.001) return;
      const freq = midiToHz(midi);
      const gain = ctx.createGain();
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();

      if (state.timbre === "piano") {
        osc1.type = "triangle";
        osc2.type = "sine";
        osc1.frequency.setValueAtTime(freq, startSec);
        osc2.frequency.setValueAtTime(freq * 2, startSec);
        gain.gain.setValueAtTime(0.0001, startSec);
        gain.gain.linearRampToValueAtTime(level, startSec + 0.012);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.002, level * 0.28), startSec + Math.min(durSec, 0.35));
        gain.gain.exponentialRampToValueAtTime(0.0001, startSec + durSec + 0.06);
      } else {
        osc1.type = "triangle";
        osc2.type = "sawtooth";
        osc1.frequency.setValueAtTime(freq, startSec);
        osc2.frequency.setValueAtTime(freq * 2, startSec);
        gain.gain.setValueAtTime(0.0001, startSec);
        gain.gain.linearRampToValueAtTime(level * 0.72, startSec + 0.018);
        gain.gain.setValueAtTime(level * 0.7, startSec + Math.max(0.02, durSec - 0.02));
        gain.gain.exponentialRampToValueAtTime(0.0001, startSec + durSec + 0.14);
      }

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(startSec);
      osc2.start(startSec);
      const stopAt = startSec + durSec + 0.12;
      osc1.stop(stopAt);
      osc2.stop(stopAt);
      state.activeNodes.push(osc1, osc2);
    }

    function stopPlayback() {
      state.isPlaying = false;
      if (state.playTimer) {
        clearInterval(state.playTimer);
        state.playTimer = null;
      }
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      for (const node of state.activeNodes) {
        try { node.stop(); } catch {}
      }
      state.activeNodes = [];
      $("btn-play").textContent = "Play";
      updateReadout();
    }

    function getBeatBounds(score) {
      if (state.loopPhrase && score.phrases && score.phrases[state.activePhraseIdx]) {
        const ph = score.phrases[state.activePhraseIdx];
        return { start: ph.start_beat, end: ph.end_beat };
      }
      return { start: 0, end: score.total_beats || 0 };
    }

    function startPlayback() {
      const score = parsedEditorScore() || (currentSong() && currentSong().score);
      if (!score) return;
      if (state.isPlaying) {
        stopPlayback();
        return;
      }

      const ctx = ensureAudio();
      const unitsPerBeat =
        score.beat_unit === 8 && score.beats_per_measure >= 6 && score.beats_per_measure % 3 === 0
          ? 3
          : 1;
      const bpm = (score.default_bpm || 90) * state.tempoScale;
      const secPerPulse = 60 / bpm;
      const secPerBeat = secPerPulse / unitsPerBeat;
      const bounds = getBeatBounds(score);
      const startBeat = Math.max(bounds.start, Math.min(state.playBeat, Math.max(bounds.start, bounds.end - 0.25)));
      const countInBeats = state.countIn ? 2 : 0;

      state.isPlaying = true;
      state.playStartBeat = startBeat;
      state.countInBeats = countInBeats;
      state.playOriginSec = ctx.currentTime + 0.06;
      state.lastScheduledBeat = startBeat - 0.0001;
      $("btn-play").textContent = "Stop";

      if (countInBeats > 0) {
        for (let i = 0; i < countInBeats; i += 1) {
          scheduleClick(ctx, state.playOriginSec + i * secPerPulse, i === 0);
        }
      }

      const songAudioStartSec = state.playOriginSec + countInBeats * secPerPulse;

      const pump = () => {
        if (!state.isPlaying) return;
        const now = ctx.currentTime;
        const elapsedBeats = (now - songAudioStartSec) / secPerBeat;
        const currentBeat = startBeat + elapsedBeats;
        const horizonBeat = currentBeat + 0.28 / secPerBeat;

        if (currentBeat >= bounds.end) {
          if (state.loopPhrase) {
            stopPlayback();
            state.playBeat = bounds.start;
            startPlayback();
            return;
          }
          state.playBeat = bounds.start;
          stopPlayback();
          return;
        }

        for (const part of PARTS) {
          const level = partGain(part);
          const notes = (score.parts && score.parts[part]) || [];
          for (let i = 0; i < notes.length; i += 1) {
            const note = notes[i];
            if (note.start_beat > state.lastScheduledBeat && note.start_beat <= horizonBeat && note.start_beat < bounds.end) {
              const prev = i > 0 ? notes[i - 1] : null;
              const isContinuation = !note.articulated && prev && prev.midi === note.midi && Math.abs((prev.start_beat + prev.duration_beat) - note.start_beat) < 0.03 && prev.start_beat >= startBeat - 0.001;
              if (isContinuation) continue;
              let heldBeats = note.duration_beat;
              let j = i + 1;
              while (j < notes.length && !notes[j].articulated && notes[j].midi === note.midi && Math.abs((note.start_beat + heldBeats) - notes[j].start_beat) < 0.03 && notes[j].start_beat < bounds.end) {
                heldBeats += notes[j].duration_beat;
                j += 1;
              }
              const when = songAudioStartSec + (note.start_beat - startBeat) * secPerBeat;
              if (when >= ctx.currentTime - 0.02) {
                const dur = Math.min(heldBeats, bounds.end - note.start_beat) * secPerBeat;
                scheduleNote(ctx, note.midi, Math.max(ctx.currentTime, when), Math.max(0.05, dur), level);
              }
            }
          }
        }
        state.lastScheduledBeat = Math.max(state.lastScheduledBeat, horizonBeat);
      };

      pump();
      state.playTimer = setInterval(pump, 50);

      const tickUi = () => {
        if (!state.isPlaying) return;
        const elapsed = (ctx.currentTime - songAudioStartSec) / secPerBeat;
        state.playBeat = elapsed < 0 ? startBeat : Math.min(bounds.end, startBeat + elapsed);
        updateReadout(elapsed < 0 ? Math.ceil(-elapsed) : 0);
        state.rafId = requestAnimationFrame(tickUi);
      };
      state.rafId = requestAnimationFrame(tickUi);
    }

    function measureForBeat(score, beat) {
      const pickup = score.pickup_beats || 0;
      const bpm = score.beats_per_measure || 4;
      if (pickup > 0 && beat < pickup) return 0;
      return Math.floor((beat - pickup + 0.0001) / bpm) + 1;
    }

    function updateReadout(countInRemaining = 0) {
      const score = parsedEditorScore() || (currentSong() && currentSong().score);
      if (!score) return;
      const m = measureForBeat(score, state.playBeat);
      const status = state.isPlaying
        ? countInRemaining > 0
          ? "Count-in " + countInRemaining
          : "Playing"
        : "Stopped";
      $("playhead-readout").textContent =
        "Beat " + state.playBeat.toFixed(2) + " · Measure " + m + " · " + status;

      let lyric = "—";
      const verse = score.verses && score.verses[0];
      if (verse && verse.syllables) {
        const hit = [...verse.syllables].reverse().find((s) => s.start_beat <= state.playBeat + 0.05);
        if (hit) lyric = hit.text + (hit.hyphen_next ? "-" : "");
      } else if (score.phrases) {
        const ph = score.phrases.find((p) => state.playBeat >= p.start_beat && state.playBeat < p.end_beat);
        if (ph && ph.caption) lyric = ph.caption;
      }
      $("lyric-readout").textContent = lyric;
    }

    function renderPage() {
      const select = $("page-select");
      select.innerHTML = "";
      state.pages.forEach((name, idx) => {
        const opt = document.createElement("option");
        opt.value = String(idx);
        opt.textContent = name;
        select.appendChild(opt);
      });
      if (state.pages.length === 0) {
        $("page-img").style.display = "none";
        $("pdf-empty").style.display = "block";
        $("page-prev").disabled = true;
        $("page-next").disabled = true;
        return;
      }
      state.pageIdx = Math.max(0, Math.min(state.pageIdx, state.pages.length - 1));
      select.value = String(state.pageIdx);
      $("page-img").src = "/pages/" + encodeURIComponent(state.pages[state.pageIdx]);
      $("page-img").style.display = "block";
      $("pdf-empty").style.display = "none";
      $("page-prev").disabled = state.pageIdx === 0;
      $("page-next").disabled = state.pageIdx >= state.pages.length - 1;
    }

    function renderIssues(report) {
      const pill = $("validation-pill");
      const list = $("issues-list");
      list.innerHTML = "";

      if (!report) {
        pill.className = "pill";
        pill.textContent = "Unverified";
        return;
      }
      if (report.is_valid && report.warning_count === 0) {
        pill.className = "pill ok";
        pill.textContent = "Valid · 0 errors";
      } else if (report.is_valid) {
        pill.className = "pill warn";
        pill.textContent = "Valid · " + report.warning_count + " warning(s)";
      } else {
        pill.className = "pill err";
        pill.textContent = report.error_count + " error(s) · " + report.warning_count + " warning(s)";
      }

      if (!report.issues || report.issues.length === 0) {
        const clean = document.createElement("div");
        clean.className = "empty";
        clean.textContent = "All BAML musical invariants pass.";
        list.appendChild(clean);
        return;
      }

      for (const issue of report.issues) {
        const div = document.createElement("div");
        div.className = "issue " + issue.severity;
        const loc = [
          issue.measure_number != null ? "M" + issue.measure_number : null,
          issue.part || null,
          issue.beat != null ? "beat " + issue.beat : null
        ].filter(Boolean).join(" · ");
        div.textContent = "[" + issue.severity + "] " + issue.code + (loc ? " (" + loc + ")" : "") + ": " + issue.message;
        if (issue.beat != null) {
          div.title = "Click to jump playhead to beat " + issue.beat;
          div.addEventListener("click", () => {
            state.playBeat = issue.beat;
            updateReadout();
          });
        }
        list.appendChild(div);
      }
    }

    function renderJumps(score) {
      const phraseWrap = $("phrase-jumps");
      const measureWrap = $("measure-jumps");
      phraseWrap.innerHTML = "";
      measureWrap.innerHTML = "";
      if (!score) return;

      (score.phrases || []).forEach((ph) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "jump-chip" + (state.activePhraseIdx === ph.index ? " active" : "");
        btn.textContent = ph.section_name ? "P" + (ph.index + 1) + ": " + ph.section_name : "Phrase " + (ph.index + 1);
        btn.addEventListener("click", () => {
          state.activePhraseIdx = ph.index;
          state.playBeat = ph.start_beat;
          renderJumps(score);
          updateReadout();
        });
        phraseWrap.appendChild(btn);
      });

      const pickup = score.pickup_beats || 0;
      const bpm = score.beats_per_measure || 4;
      const total = score.total_beats || 0;
      if (pickup > 0) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "jump-chip";
        btn.textContent = "Pickup";
        btn.addEventListener("click", () => {
          state.playBeat = 0;
          updateReadout();
        });
        measureWrap.appendChild(btn);
      }
      let m = 1;
      for (let b = pickup; b < total - 0.01; b += bpm) {
        const startBeat = b;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "jump-chip";
        btn.textContent = "M" + m;
        btn.addEventListener("click", () => {
          state.playBeat = startBeat;
          updateReadout();
        });
        measureWrap.appendChild(btn);
        m += 1;
      }
    }

    function populateSongView() {
      stopPlayback();
      const song = currentSong();
      const songSelect = $("song-select");
      songSelect.innerHTML = "";
      state.songs.forEach((s, idx) => {
        const opt = document.createElement("option");
        opt.value = String(idx);
        opt.textContent = (s.approved ? "✓ " : "") + s.title + " (" + s.slug + ")";
        songSelect.appendChild(opt);
      });

      if (!song) {
        $("json-editor").value = "";
        $("approval-pill").textContent = "No songs";
        renderIssues(null);
        return;
      }

      songSelect.value = String(state.songIdx);
      $("json-editor").value = song.score ? JSON.stringify(song.score, null, 2) : song.raw;
      $("approval-pill").className = "pill" + (song.approved ? " ok" : "");
      $("approval-pill").textContent = song.approved ? "Approved" : "Needs Review";
      $("btn-approve").textContent = song.approved ? "Unapprove" : "Approve";

      if (song.score) {
        $("meta-title").value = song.score.title || "";
        $("meta-tune").value = song.score.tune_name || "";
        $("meta-composer").value = song.score.composer || "";
        $("meta-role").value = song.liturgicalRole || "Hymn";
        $("meta-tonic").value = String(song.score.key_tonic_pc ?? 0);
        $("meta-mode").value = song.score.mode || "major";
        $("meta-bpm").value = String(song.score.default_bpm ?? 90);
        $("meta-pickup").value = String(song.score.pickup_beats ?? 0);
      }

      if (song.pageNumber && state.pages.length >= song.pageNumber) {
        state.pageIdx = song.pageNumber - 1;
        renderPage();
      }

      state.playBeat = 0;
      state.activePhraseIdx = 0;
      renderIssues(song.report);
      renderJumps(song.score);
      updateReadout();
    }

    function syncMetadataToEditor() {
      const score = parsedEditorScore();
      if (!score) return;
      score.title = $("meta-title").value;
      score.tune_name = $("meta-tune").value.trim() || null;
      score.composer = $("meta-composer").value.trim() || null;
      score.key_tonic_pc = Number($("meta-tonic").value || 0);
      score.mode = $("meta-mode").value;
      score.default_bpm = Number($("meta-bpm").value || 90);
      score.pickup_beats = Number($("meta-pickup").value || 0);
      $("json-editor").value = JSON.stringify(score, null, 2);
      renderJumps(score);
      updateReadout();
    }

    async function verifyCurrent() {
      const raw = $("json-editor").value;
      const res = await fetch("/api/qa/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ raw })
      });
      const data = await res.json();
      renderIssues(data.report);
      if (data.score) renderJumps(data.score);
      return data;
    }

    async function saveCurrent() {
      const song = currentSong();
      if (!song) return;
      const res = await fetch("/api/qa/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          file: song.file,
          raw: $("json-editor").value,
          liturgicalRole: $("meta-role").value.trim() || "Hymn"
        })
      });
      const data = await res.json();
      renderIssues(data.report);
      if (res.ok && data.score) {
        song.score = data.score;
        song.raw = JSON.stringify(data.score, null, 2);
        song.report = data.report;
        song.liturgicalRole = $("meta-role").value.trim() || "Hymn";
        $("json-editor").value = song.raw;
        renderJumps(data.score);
      }
    }

    async function toggleApprove() {
      const song = currentSong();
      if (!song) return;
      const nextApproved = !song.approved;
      const res = await fetch("/api/qa/approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          file: song.file,
          approved: nextApproved,
          liturgicalRole: $("meta-role").value.trim() || "Hymn"
        })
      });
      const data = await res.json();
      renderIssues(data.report);
      if (res.ok) {
        song.approved = data.approved;
        populateSongView();
      }
    }

    async function loadState() {
      const res = await fetch("/api/qa/state");
      const data = await res.json();
      state.pages = data.pages || [];
      state.songs = data.songs || [];
      $("service-pill").textContent = data.serviceLabel || data.serviceSlug || "QA Workspace";
      renderPage();
      populateSongView();
    }

    $("song-select").addEventListener("change", (e) => {
      state.songIdx = Number(e.target.value);
      populateSongView();
    });
    $("page-select").addEventListener("change", (e) => {
      state.pageIdx = Number(e.target.value);
      renderPage();
    });
    $("page-prev").addEventListener("click", () => { state.pageIdx -= 1; renderPage(); });
    $("page-next").addEventListener("click", () => { state.pageIdx += 1; renderPage(); });
    $("page-zoom").addEventListener("click", () => {
      const zoomed = $("pdf-stage").classList.toggle("zoom-full");
      $("page-zoom").textContent = zoomed ? "Fit Width" : "Zoom 100%";
    });

    $("btn-play").addEventListener("click", startPlayback);
    $("btn-stop").addEventListener("click", () => { state.playBeat = 0; stopPlayback(); });
    $("btn-pitch").addEventListener("click", () => {
      const score = parsedEditorScore() || (currentSong() && currentSong().score);
      if (!score) return;
      const notes = (score.parts && score.parts[state.myPart]) || [];
      const note = notes.find((n) => n.start_beat >= state.playBeat - 0.01) || notes[0];
      if (!note) return;
      const ctx = ensureAudio();
      scheduleNote(ctx, note.midi, ctx.currentTime + 0.02, 0.9, 0.35);
    });
    $("chk-countin").addEventListener("change", (e) => { state.countIn = e.target.checked; });
    $("chk-loop").addEventListener("change", (e) => { state.loopPhrase = e.target.checked; });
    $("tempo-select").addEventListener("change", (e) => { state.tempoScale = Number(e.target.value); });

    document.querySelectorAll("[data-timbre]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.timbre = btn.getAttribute("data-timbre");
        document.querySelectorAll("[data-timbre]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    document.querySelectorAll("[data-mypart]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.myPart = btn.getAttribute("data-mypart");
        document.querySelectorAll("[data-mypart]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    document.querySelectorAll("[data-guide]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.guide = btn.getAttribute("data-guide");
        document.querySelectorAll("[data-guide]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
    document.querySelectorAll("[data-voice]").forEach((chk) => {
      chk.addEventListener("change", () => {
        state.voices[chk.getAttribute("data-voice")] = chk.checked;
      });
    });

    ["meta-title", "meta-tune", "meta-composer", "meta-tonic", "meta-mode", "meta-bpm", "meta-pickup"].forEach((id) => {
      $(id).addEventListener("change", syncMetadataToEditor);
    });

    $("btn-verify").addEventListener("click", verifyCurrent);
    $("btn-save").addEventListener("click", saveCurrent);
    $("btn-approve").addEventListener("click", toggleApprove);

    loadState();
  </script>
</body>
</html>`;
}

/**
 * Starts the local Side-by-Side PDF Audit & Live Audition QA server on 127.0.0.1.
 */
export async function startPreviewServer(options: PreviewOptions): Promise<PreviewServerHandle> {
  const dirInfo = await stat(options.dir).catch(() => null);
  if (!dirInfo?.isDirectory()) {
    throw new Error(`Preview directory does not exist: ${options.dir}`);
  }

  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port number: ${port}`);
  }

  const html = renderPreviewHtml();

  const server = createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url ?? "/", `http://${host}:${port}`);
      const pathname = requestUrl.pathname;

      if (req.method === "GET" && pathname === "/") {
        sendHtml(res, html);
        return;
      }

      if (req.method === "GET" && (await handlePageAssetRequest(res, options.dir, pathname))) {
        return;
      }

      if (await handleApiRequest(req, res, options.dir, pathname)) {
        return;
      }

      sendJson(res, 404, { error: `Not found: ${req.method} ${pathname}` });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { ok: false, error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { ok: false, error: message });
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo | null;
  const actualPort = address?.port ?? port;
  const url = `http://${host}:${actualPort}`;

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await new Promise<void>((resolveClose, rejectClose) => {
      server.close((err) => {
        if (err && (err as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") {
          rejectClose(err);
        } else {
          resolveClose();
        }
      });
      server.closeAllConnections?.();
    });
  };

  return { server, url, port: actualPort, close };
}
