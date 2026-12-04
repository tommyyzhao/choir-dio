import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import {
  type ValidationIssue,
  type ValidationReport,
  ValidationSeverity,
} from "../../src/shared/baml.js";
import { discoverIngestWorkspace, parseAndValidateText } from "./workspace.js";

export interface VerifyOptions {
  targetPath: string;
  fixHints?: boolean;
}

export interface VerifyFileResult {
  filePath: string;
  relativePath: string;
  slug: string | null;
  title: string | null;
  parseFailed: boolean;
  report: ValidationReport;
  diagnostics: string[];
}

export interface VerifyResult {
  targetPath: string;
  files: VerifyFileResult[];
  totalFiles: number;
  validFiles: number;
  errorCount: number;
  warningCount: number;
  exitCode: number;
  summaryText: string;
}

const FIX_HINTS_BY_CODE: Record<string, string> = {
  SAP_PARSE_ERROR:
    "Return valid JSON matching SongScore in baml_src/schema.baml with all required top-level fields and parts.{Soprano,Alto,Tenor,Bass}.",
  EMPTY_SLUG: "Set slug to a non-empty lowercase kebab-case identifier (e.g. 'advent-hymn').",
  EMPTY_TITLE: "Set title to the non-empty hymn or anthem title.",
  KEY_TONIC_OUT_OF_RANGE: "Set key_tonic_pc to an integer in 0..11 (0=C, 4=E, 5=F, 7=G, etc.).",
  TIME_SIG_NUMERATOR_INVALID: "Set beats_per_measure to an integer in 1..12.",
  TIME_SIG_DENOMINATOR_INVALID: "Set beat_unit to 1, 2, 4, 8, or 16.",
  BPM_OUT_OF_RANGE: "Set default_bpm to an integer in 30..240.",
  PICKUP_OUT_OF_RANGE:
    "Set pickup_beats in [0, beats_per_measure) so the anacrusis fits within one measure.",
  TOTAL_BEATS_INVALID: "Set total_beats to the positive total beat duration of the piece.",
  NO_PHRASES: "Define contiguous Phrase entries covering [0.0, total_beats].",
  PHRASE_INDEX_DISCONTINUITY: "Number phrases sequentially starting at index 0 (0, 1, 2, ...).",
  PHRASE_EMPTY_SPAN: "Ensure each phrase has end_beat > start_beat.",
  PHRASE_CONTINUITY_GAP:
    "Make phrases contiguous: phrase[i].start_beat must equal phrase[i-1].end_beat (starting at 0.0).",
  PHRASE_TOTAL_MISMATCH: "Set total_beats equal to the final phrase's end_beat.",
  PICKUP_ALIGNMENT:
    "Ensure (total_beats - pickup_beats) or total_beats is an exact multiple of beats_per_measure.",
  PICKUP_EMPTY:
    "Start at least one voice's pickup note inside [0, pickup_beats), or set pickup_beats to 0.",
  NON_POSITIVE_DURATION: "Ensure every NoteEvent has duration_beat > 0.",
  NEGATIVE_START_BEAT: "Shift notes so every start_beat >= 0.0.",
  NOTE_EXCEEDS_TOTAL_BEATS:
    "Trim note durations or increase total_beats so start_beat + duration_beat <= total_beats.",
  UNSORTED_NOTES: "Sort each part's NoteEvent array in ascending start_beat order.",
  OVERLAPPING_NOTES:
    "Adjust start_beat/duration_beat so notes within a single voice do not overlap.",
  VOICE_RANGE_EXTREME:
    "Check clef reading (especially Tenor treble-8vb vs bass clef) and transpose misplaced octave by +/-12 MIDI.",
  VOICE_RANGE_TESSITURA:
    "Verify whether the note was read an octave too high/low against standard choral tessitura.",
  INVALID_PHRASE_INDEX:
    "Set each note's phrase_index to the valid index of the Phrase spanning that beat.",
  PHRASE_SEAM_CROSSING:
    "Split notes that cross a phrase boundary at phrase.end_beat (use articulated: true on the second phrase's note).",
  LOOP_SEAM_TIED_START:
    "Ensure the first note in each phrase for each voice has articulated: true for clean A-B loop seams.",
  EMPTY_PART: "Populate NoteEvents for all four SATB voices (Soprano, Alto, Tenor, Bass).",
  VOICE_MEAN_INVERSION:
    "Voice mean sits above the voice above it; check treble-8vb/bass clef and shift by +/-12 MIDI.",
  SEVERE_VOICE_CROSSING:
    "Check for an octave misread or swapped Alto/Tenor/Bass line at this beat.",
  VOICE_CROSSING: "Verify intentional part crossing vs an octave/staff misread at this beat.",
  BARLINE_CROSSING:
    "Split any note crossing a barline into two NoteEvents at the measure boundary with articulated: false on the tie continuation.",
  MEASURE_BEAT_OVERFLOW:
    "Reduce note durations or check tuplets/dots in this measure so beat sum matches beats_per_measure.",
  MEASURE_BEAT_SUM_MISMATCH:
    "Adjust note durations in this measure so the sum equals expected measure beats (or verify pickup_beats).",
  MEASURE_HAS_REST:
    "Confirm the missing beats in this measure represent an intentional rest rather than an omitted note.",
  MEASURE_WHOLE_REST:
    "Confirm this voice intentionally rests for the whole measure (common in polyphonic anthems).",
  EMPTY_VERSE_SYLLABLES: "Populate SyllableAnchors for this verse or remove the empty verse entry.",
  EMPTY_SYLLABLE_TEXT: "Remove blank SyllableAnchors or fill in the sung syllable text.",
  SYLLABLE_OUT_OF_BOUNDS: "Ensure every syllable start_beat falls inside [0, total_beats).",
  SYLLABLE_ORDER_OR_DUPLICATE:
    "Sort syllables in strictly increasing start_beat order with no duplicate timestamps.",
  ORPHAN_SYLLABLE:
    "Align each syllable's start_beat with an articulated note onset (Soprano onset for strophic hymns).",
  SYLLABLE_NOTE_MISMATCH:
    "Check melismas/slurs: strophic verse syllable count cannot exceed articulated Soprano note count.",
  SPARSE_SYLLABLES:
    "Confirm remaining articulated notes are melismatic or add missing syllables for this verse.",
  INVALID_VERSE_NUMBER: "Number verses sequentially starting at 1.",
  DUPLICATE_VERSE_NUMBER: "Ensure each VerseLyrics entry has a unique verse_number.",
};

function formatBeatValue(beat: number | null | undefined): string {
  if (beat === null || beat === undefined || !Number.isFinite(beat)) {
    return "none";
  }
  return Number.isInteger(beat) ? String(beat) : String(Number(beat.toFixed(3)));
}

/**
 * Formats a single BAML ValidationIssue with explicit fields for 1-turn T3 repair.
 */
export function formatValidationIssue(issue: ValidationIssue, fixHints = false): string {
  const measureStr =
    issue.measure_number === null || issue.measure_number === undefined
      ? "none"
      : String(issue.measure_number);
  const partStr = issue.part ?? "none";
  const beatStr = formatBeatValue(issue.beat);
  const line = `[${issue.severity}] measure_number=${measureStr} part=${partStr} beat=${beatStr} code=${issue.code} message=${issue.message}`;
  if (!fixHints) {
    return line;
  }
  const hint = FIX_HINTS_BY_CODE[issue.code];
  return hint ? `${line}\n  fix_hint: ${hint}` : line;
}

async function resolveTargetFiles(
  targetPath: string,
): Promise<Array<{ abs: string; rel: string }>> {
  const resolved = resolve(targetPath);
  const info = await stat(resolved).catch(() => null);
  if (!info) {
    throw new Error(`Verify target not found: ${targetPath}`);
  }
  if (info.isFile()) {
    return [{ abs: resolved, rel: basename(resolved) }];
  }
  if (!info.isDirectory()) {
    throw new Error(`Verify target is neither a file nor directory: ${targetPath}`);
  }

  const workspace = await discoverIngestWorkspace(resolved, { allowRawText: true });
  if (workspace.songs.length === 0) {
    throw new Error(`No song JSON or raw score text files found in ${targetPath}`);
  }
  return workspace.songs.map((song) => ({ abs: song.absPath, rel: song.relPath }));
}

/**
 * Runs BAML Schema-Aligned Parsing and musical invariant checks on a file or directory.
 */
export async function verifySongs(options: VerifyOptions): Promise<VerifyResult> {
  const fixHints = Boolean(options.fixHints);
  const filesToVerify = await resolveTargetFiles(options.targetPath);
  const results: VerifyFileResult[] = [];

  let validFiles = 0;
  let totalErrors = 0;
  let totalWarnings = 0;
  const outputLines: string[] = [];

  for (const file of filesToVerify) {
    const raw = await readFile(file.abs, "utf8");
    const parsed = await parseAndValidateText(raw);
    const diagnostics = parsed.report.issues.map((issue) => formatValidationIssue(issue, fixHints));

    if (parsed.report.is_valid) {
      validFiles += 1;
      outputLines.push(
        `PASS ${file.rel} (${parsed.score?.slug ?? "unknown"}, ${parsed.report.measure_count} measures, ${parsed.report.warning_count} warnings)`,
      );
    } else {
      outputLines.push(
        `FAIL ${file.rel} (${parsed.report.error_count} errors, ${parsed.report.warning_count} warnings)`,
      );
    }

    for (const line of diagnostics) {
      outputLines.push(`  ${line}`);
    }

    totalErrors += parsed.report.error_count;
    totalWarnings += parsed.report.warning_count;

    results.push({
      filePath: file.abs,
      relativePath: file.rel,
      slug: parsed.score?.slug ?? null,
      title: parsed.score?.title ?? null,
      parseFailed: parsed.parseFailed,
      report: parsed.report,
      diagnostics,
    });
  }

  outputLines.push(
    `Summary: ${validFiles}/${results.length} valid, ${totalErrors} error(s), ${totalWarnings} warning(s).`,
  );

  if (fixHints && totalErrors > 0) {
    outputLines.push(
      `1-Turn Repair Guidance: pass failing JSON + diagnostics above to RepairHymnScore in baml_src/ingest.baml (contract: baml_src/schema.baml) and re-run \`choir-ingest verify\`.`,
    );
  }

  const hasErrorIssue = results.some((r) =>
    r.report.issues.some((issue) => issue.severity === ValidationSeverity.Error),
  );

  return {
    targetPath: resolve(options.targetPath),
    files: results,
    totalFiles: results.length,
    validFiles,
    errorCount: totalErrors,
    warningCount: totalWarnings,
    exitCode: totalErrors > 0 || hasErrorIssue ? 1 : 0,
    summaryText: outputLines.join("\n"),
  };
}
