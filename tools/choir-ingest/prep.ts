import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { BamlIngestRuntime, SongScore, ValidationReport } from "../../src/shared/baml.js";
import { bamlNode } from "../../src/shared/baml-node.js";
import {
  type CommandRunner,
  defaultCommandRunner,
  type PrepManifest,
  type PrepPageEntry,
  type PrepSongEntry,
  slugify,
  titleFromFilename,
  writeManifest,
} from "./workspace.js";

export interface PrepOptions {
  pdfPath: string;
  outDir?: string;
  service?: string;
  dpi?: number;
  llm?: boolean;
}

export interface PrepDeps {
  runCommand?: CommandRunner;
  extractPage?: BamlIngestRuntime["extractHymnPageFromBase64"];
  validateScore?: BamlIngestRuntime["validateSongScore"];
}

export interface PrepLlmExtraction {
  pageNumber: number;
  slug: string;
  file: string;
  report: ValidationReport;
}

export interface PrepResult {
  outDir: string;
  manifestPath: string;
  taskPath: string;
  manifest: PrepManifest;
  pages: string[];
  generatedSongFiles: string[];
  llmExtractions: PrepLlmExtraction[];
}

function buildT3TaskMarkdown(manifest: PrepManifest, outDir: string): string {
  const pageList = manifest.pages
    .map((page) => `- Page ${page.pageNumber}: \`${page.file}\``)
    .join("\n");

  return `# Local T3 Hymnal Transcription Task — ${manifest.serviceLabel}

This workspace was prepared from \`${manifest.sourcePdf}\` at ${manifest.dpi} DPI for **$0 local transcription** using your local SOTA vision model in T3.

## Canonical BAML References (Read First)
- Schema contract: \`baml_src/schema.baml\` (\`SongScore\`, \`Phrase\`, \`NoteEvent\`, \`VoiceParts\`, \`VerseLyrics\`, \`SyllableAnchor\`)
- Extraction & repair spec: \`baml_src/ingest.baml\` (\`ExtractHymnPage\`, \`RepairHymnScore\`)
- Deterministic musical checks: \`baml_src/validation.baml\` (\`validate_song_score\`, \`ParseAndValidateSongScore\`)

## Rendered Score Pages
${pageList}

## Output Requirements
Write one JSON file per hymn/anthem into \`${manifest.songsDir}/<slug>.json\` inside \`${outDir}\`:
1. Set \`start_beat = 0.0\` at the start of audio; if there is an anacrusis/pickup, set \`pickup_beats\` to its duration so bar 1 beat 1 starts at \`pickup_beats\`.
2. Encode \`Soprano\`, \`Alto\`, \`Tenor\`, and \`Bass\` in concert MIDI pitch (C4 = 60). Read treble-8vb and bass clefs carefully so Tenor sits in \`48..69\` rather than an octave too high.
3. Split tied notes across barlines or beat boundaries with \`articulated: true\` on the onset and \`articulated: false\` on tied continuations.
4. Cover \`[0.0, total_beats]\` contiguously with \`phrases\`, ensuring every voice's first note in each phrase has \`articulated: true\` for clean A-B looping.
5. For strophic hymns, put all verses in \`verses\` with \`SyllableAnchor\`s aligned to articulated Soprano note onsets (\`hyphen_next: true\` when hyphenated, omitting trailing hyphens from \`text\`).

## Verify, Audit & Publish Commands
\`\`\`bash
bun run ingest verify "${join(outDir, manifest.songsDir)}" --fix-hints
bun run ingest preview "${outDir}"
bun run ingest publish "${outDir}" --service "${manifest.serviceLabel}" --date YYYY-MM-DD --current --local
\`\`\`
`;
}

async function normalizeRenderedPages(pagesDir: string): Promise<PrepPageEntry[]> {
  const entries = await readdir(pagesDir, { withFileTypes: true });
  const rawPages: Array<{ pageNumber: number; name: string }> = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = /^page-(\d+)\.png$/i.exec(entry.name);
    if (!match) continue;
    const pageNumber = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(pageNumber) && pageNumber > 0) {
      rawPages.push({ pageNumber, name: entry.name });
    }
  }

  rawPages.sort((a, b) => a.pageNumber - b.pageNumber);
  if (rawPages.length === 0) {
    throw new Error(`pdftoppm produced no page-*.png files in ${pagesDir}`);
  }

  const maxPage = rawPages[rawPages.length - 1]?.pageNumber ?? rawPages.length;
  const padWidth = Math.max(2, String(maxPage).length);

  // Stage through temporary names first so page-1.png -> page-01.png never collides.
  const staged: Array<{ pageNumber: number; tempPath: string; finalName: string }> = [];
  for (let idx = 0; idx < rawPages.length; idx += 1) {
    const item = rawPages[idx];
    if (!item) continue;
    const finalName = `page-${String(item.pageNumber).padStart(padWidth, "0")}.png`;
    const tempPath = join(pagesDir, `.__staging_${idx}_${item.pageNumber}.png`);
    await rename(join(pagesDir, item.name), tempPath);
    staged.push({ pageNumber: item.pageNumber, tempPath, finalName });
  }

  const result: PrepPageEntry[] = [];
  for (const item of staged) {
    await rename(item.tempPath, join(pagesDir, item.finalName));
    result.push({
      pageNumber: item.pageNumber,
      file: `pages/${item.finalName}`,
      songSlugs: [],
    });
  }

  return result;
}

function dedupeSlug(baseSlug: string, usedSlugs: Set<string>, pageNumber: number): string {
  const clean = slugify(baseSlug);
  if (!usedSlugs.has(clean)) {
    usedSlugs.add(clean);
    return clean;
  }
  let candidate = `${clean}-p${pageNumber}`;
  let suffix = 2;
  while (usedSlugs.has(candidate)) {
    candidate = `${clean}-p${pageNumber}-${suffix}`;
    suffix += 1;
  }
  usedSlugs.add(candidate);
  return candidate;
}

/**
 * Renders a scanned hymnal PDF into 300 DPI PNG pages, manifest.json, and T3_TASK.md.
 */
export async function prepPdf(options: PrepOptions, deps?: PrepDeps): Promise<PrepResult> {
  const resolvedPdfPath = resolve(options.pdfPath);
  const pdfInfo = await stat(resolvedPdfPath).catch(() => null);
  if (!pdfInfo?.isFile()) {
    throw new Error(`PDF file not found: ${options.pdfPath}`);
  }

  const dpi = options.dpi ?? 300;
  if (!Number.isInteger(dpi) || dpi < 72 || dpi > 1200) {
    throw new Error(`Invalid --dpi value (${dpi}); expected integer between 72 and 1200.`);
  }

  const serviceLabel = options.service?.trim() || titleFromFilename(resolvedPdfPath);
  const serviceSlug = slugify(serviceLabel);
  const outDir = resolve(options.outDir ?? join(".local", serviceSlug));
  const pagesDir = join(outDir, "pages");
  const songsDir = join(outDir, "songs");

  await mkdir(pagesDir, { recursive: true });
  await mkdir(songsDir, { recursive: true });

  const existingPageFiles = await readdir(pagesDir, { withFileTypes: true });
  for (const entry of existingPageFiles) {
    if (entry.isFile() && /^page-\d+\.png$/i.test(entry.name)) {
      await rm(join(pagesDir, entry.name), { force: true });
    }
  }

  const runCommand = deps?.runCommand ?? defaultCommandRunner;
  const prefix = join(pagesDir, "page");
  const proc = await runCommand("pdftoppm", ["-png", "-r", String(dpi), resolvedPdfPath, prefix], {
    cwd: outDir,
  });
  if (proc.exitCode !== 0) {
    const detail = (proc.stderr || proc.stdout).trim() || `exit code ${proc.exitCode}`;
    throw new Error(`pdftoppm failed: ${detail}`);
  }

  const pages = await normalizeRenderedPages(pagesDir);
  const songs: PrepSongEntry[] = [];
  const generatedSongFiles: string[] = [];
  const llmExtractions: PrepLlmExtraction[] = [];

  if (options.llm) {
    const extractPage = deps?.extractPage ?? bamlNode.extractHymnPageFromBase64;
    const validateScore = deps?.validateScore ?? bamlNode.validateSongScore;
    const usedSlugs = new Set<string>();

    for (const page of pages) {
      const pngBuffer = await readFile(join(outDir, page.file));
      const extracted = await extractPage({
        base64: pngBuffer.toString("base64"),
        mimeType: "image/png",
        pageNumber: page.pageNumber,
        serviceHint: serviceLabel,
      });

      const uniqueSlug = dedupeSlug(
        extracted.slug || `${serviceSlug}-p${page.pageNumber}`,
        usedSlugs,
        page.pageNumber,
      );
      const normalizedScore: SongScore = { ...extracted, slug: uniqueSlug };
      const songRelFile = `songs/${uniqueSlug}.json`;
      await writeFile(
        join(outDir, songRelFile),
        `${JSON.stringify(normalizedScore, null, 2)}\n`,
        "utf8",
      );

      const report = await validateScore(normalizedScore);
      page.songSlugs.push(uniqueSlug);
      songs.push({
        slug: uniqueSlug,
        file: songRelFile,
        pageNumber: page.pageNumber,
        sortOrder: songs.length + 1,
        approved: false,
        approvedAt: null,
      });
      generatedSongFiles.push(songRelFile);
      llmExtractions.push({
        pageNumber: page.pageNumber,
        slug: uniqueSlug,
        file: songRelFile,
        report,
      });
    }
  }

  const manifest: PrepManifest = {
    version: 1,
    createdAt: new Date().toISOString(),
    serviceLabel,
    serviceSlug,
    sourcePdf: basename(resolvedPdfPath),
    dpi,
    pagesDir: "pages",
    songsDir: "songs",
    pages,
    songs,
  };

  await writeManifest(outDir, manifest);
  const manifestPath = join(outDir, "manifest.json");
  const taskPath = join(outDir, "T3_TASK.md");
  await writeFile(taskPath, buildT3TaskMarkdown(manifest, outDir), "utf8");

  return {
    outDir,
    manifestPath,
    taskPath,
    manifest,
    pages: pages.map((page) => page.file),
    generatedSongFiles,
    llmExtractions,
  };
}
