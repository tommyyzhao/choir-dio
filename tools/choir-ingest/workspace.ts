import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  type SongScore,
  type ValidationReport,
  ValidationSeverity,
} from "../../src/shared/baml.js";
import { bamlNode } from "../../src/shared/baml-node.js";

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options?: { cwd?: string },
) => Promise<CommandResult>;

export interface PrepPageEntry {
  pageNumber: number;
  file: string;
  songSlugs: string[];
}

export interface PrepSongEntry {
  slug: string;
  file: string;
  pageNumber?: number;
  liturgicalRole?: string;
  sortOrder?: number;
  approved?: boolean;
  approvedAt?: string | null;
}

export interface PrepManifest {
  version: 1;
  createdAt: string;
  serviceLabel: string;
  serviceSlug: string;
  sourcePdf: string;
  dpi: number;
  pagesDir: string;
  songsDir: string;
  pages: PrepPageEntry[];
  songs: PrepSongEntry[];
}

export interface DiscoveredSongFile {
  absPath: string;
  relPath: string;
  manifestEntry: PrepSongEntry | null;
}

export interface DiscoveredWorkspace {
  rootDir: string;
  pagesDir: string;
  songsDir: string;
  manifest: PrepManifest | null;
  pages: string[];
  songs: DiscoveredSongFile[];
}

export interface ParsedSongResult {
  score: SongScore | null;
  report: ValidationReport;
  parseFailed: boolean;
}

const VERIFY_TEXT_EXTENSIONS = new Set([".json", ".txt", ".raw", ".md"]);
const IGNORED_SONG_FILENAMES = new Set([
  "manifest.json",
  "readme.md",
  "page-check.json",
  "page-accept.json",
  "t3_task.md",
]);

function resolveExecutable(command: string, cwd: string): string {
  if (command !== "wrangler") {
    return command;
  }
  const candidates = [
    join(cwd, "node_modules", ".bin", "wrangler"),
    join(process.cwd(), "node_modules", ".bin", "wrangler"),
  ];
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  return command;
}

/**
 * Default child-process runner for pdftoppm and local wrangler commands.
 */
export const defaultCommandRunner: CommandRunner = (command, args, options) => {
  const cwd = options?.cwd ?? process.cwd();
  const executable = resolveExecutable(command, cwd);

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(executable, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" && command === "pdftoppm") {
        rejectPromise(
          new Error(
            "pdftoppm was not found on PATH. Install poppler (e.g. `brew install poppler`) and retry.",
          ),
        );
        return;
      }
      rejectPromise(err);
    });

    child.on("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout,
        stderr,
      });
    });
  });
};

export function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "service";
}

export function titleFromFilename(filePath: string): string {
  const base = basename(filePath, extname(filePath))
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return base || "Sunday Service";
}

export function compareNatural(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}

export function resolveSafeChildPath(rootDir: string, relativeOrFile: string): string {
  if (!relativeOrFile || relativeOrFile.includes("\0")) {
    throw new Error(`Invalid relative path: ${relativeOrFile}`);
  }
  const absRoot = resolve(rootDir);
  const absTarget = resolve(absRoot, relativeOrFile);
  const rel = relative(absRoot, absTarget);
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Path escapes workspace root: ${relativeOrFile}`);
  }
  return absTarget;
}

export async function readManifest(dir: string): Promise<PrepManifest | null> {
  const manifestPath = join(dir, "manifest.json");
  try {
    const raw = await readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<PrepManifest>;
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    return {
      version: 1,
      createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : new Date().toISOString(),
      serviceLabel:
        typeof parsed.serviceLabel === "string" ? parsed.serviceLabel : titleFromFilename(dir),
      serviceSlug:
        typeof parsed.serviceSlug === "string"
          ? parsed.serviceSlug
          : slugify(parsed.serviceLabel ?? basename(dir)),
      sourcePdf: typeof parsed.sourcePdf === "string" ? parsed.sourcePdf : "",
      dpi: typeof parsed.dpi === "number" ? parsed.dpi : 300,
      pagesDir: typeof parsed.pagesDir === "string" ? parsed.pagesDir : "pages",
      songsDir: typeof parsed.songsDir === "string" ? parsed.songsDir : "songs",
      pages: Array.isArray(parsed.pages) ? parsed.pages : [],
      songs: Array.isArray(parsed.songs) ? parsed.songs : [],
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

export async function writeManifest(dir: string, manifest: PrepManifest): Promise<void> {
  const manifestPath = join(dir, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    return info.isFile();
  } catch {
    return false;
  }
}

async function listMatchingFiles(dir: string, exts: Set<string>): Promise<string[]> {
  if (!(await isDirectory(dir))) {
    return [];
  }
  const entries = await readdir(dir, { withFileTypes: true });
  return entries
    .filter((entry) => {
      if (!entry.isFile()) return false;
      const lower = entry.name.toLowerCase();
      if (IGNORED_SONG_FILENAMES.has(lower)) return false;
      return exts.has(extname(lower));
    })
    .map((entry) => entry.name)
    .sort(compareNatural);
}

/**
 * Discovers scanned PNG pages and candidate song files in a prep workspace or flat fixture folder.
 */
export async function discoverIngestWorkspace(
  dir: string,
  options?: { allowRawText?: boolean },
): Promise<DiscoveredWorkspace> {
  const rootDir = resolve(dir);
  if (!(await isDirectory(rootDir))) {
    throw new Error(`Directory does not exist: ${dir}`);
  }

  const manifest = await readManifest(rootDir);
  const pagesSubdir = join(rootDir, manifest?.pagesDir || "pages");
  const pagesDir = (await isDirectory(pagesSubdir)) ? pagesSubdir : rootDir;
  const pages = await listMatchingFiles(pagesDir, new Set([".png"]));

  const songsSubdir = join(rootDir, manifest?.songsDir || "songs");
  const hasSongsSubdir = await isDirectory(songsSubdir);
  const songsDir = hasSongsSubdir ? songsSubdir : rootDir;

  const songExts = options?.allowRawText ? VERIFY_TEXT_EXTENSIONS : new Set([".json"]);
  const seenAbs = new Set<string>();
  const songs: DiscoveredSongFile[] = [];

  if (manifest && manifest.songs.length > 0) {
    const orderedManifestEntries = manifest.songs
      .map((entry, idx) => ({ entry, idx }))
      .sort((a, b) => {
        const orderA = a.entry.sortOrder ?? a.idx;
        const orderB = b.entry.sortOrder ?? b.idx;
        return orderA - orderB || a.idx - b.idx;
      });

    for (const { entry } of orderedManifestEntries) {
      const candidate = resolveSafeChildPath(rootDir, entry.file);
      if (await isFile(candidate)) {
        seenAbs.add(candidate);
        songs.push({
          absPath: candidate,
          relPath: relative(rootDir, candidate).replaceAll("\\", "/"),
          manifestEntry: entry,
        });
      }
    }
  }

  const diskFiles = await listMatchingFiles(songsDir, songExts);
  for (const name of diskFiles) {
    const absPath = join(songsDir, name);
    if (seenAbs.has(absPath)) continue;
    seenAbs.add(absPath);
    songs.push({
      absPath,
      relPath: relative(rootDir, absPath).replaceAll("\\", "/"),
      manifestEntry: null,
    });
  }

  return {
    rootDir,
    pagesDir,
    songsDir,
    manifest,
    pages,
    songs,
  };
}

export function extractParseErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? raw.trim();
  return firstLine.replace(/^baml error:\s*/i, "").trim() || "Failed to parse SongScore";
}

/**
 * Runs BAML Schema-Aligned Parsing and deterministic validation, normalizing ParseError into a report.
 */
export async function parseAndValidateText(rawText: string): Promise<ParsedSongResult> {
  try {
    const parsed = await bamlNode.parseAndValidateSongScore(rawText);
    return {
      score: parsed.score,
      report: parsed.report,
      parseFailed: false,
    };
  } catch (err) {
    return {
      score: null,
      parseFailed: true,
      report: {
        is_valid: false,
        error_count: 1,
        warning_count: 0,
        measure_count: 0,
        issues: [
          {
            severity: ValidationSeverity.Error,
            code: "SAP_PARSE_ERROR",
            part: null,
            measure_number: null,
            phrase_index: null,
            beat: null,
            message: extractParseErrorMessage(err),
          },
        ],
      },
    };
  }
}
