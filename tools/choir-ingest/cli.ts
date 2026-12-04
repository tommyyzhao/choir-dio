import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { type PrepDeps, prepPdf } from "./prep.js";
import { type PreviewServerHandle, startPreviewServer } from "./preview.js";
import { type PublishDeps, publishService } from "./publish.js";
import { verifySongs } from "./verify.js";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

export interface CliOptions {
  io?: CliIo;
  prepDeps?: PrepDeps;
  publishDeps?: PublishDeps;
  waitForPreviewShutdown?: (handle: PreviewServerHandle) => Promise<void>;
}

const DEFAULT_IO: CliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

const USAGE = `choir-ingest — Local PDF transcription, BAML validation, QA preview & publishing

Usage:
  choir-ingest prep <pdfPath> [--out <dir>] [--service <name>] [--dpi 300] [--llm]
  choir-ingest verify <targetPath> [--fix-hints]
  choir-ingest preview <dir> [--port 4173]
  choir-ingest publish <dir> --service <label> --date <YYYY-MM-DD> [--slug <slug>] [--current] [--url <workerUrl> --token <token>] [--local] [--persist-to <dir>]
`;

function waitForProcessSignal(handle: PreviewServerHandle): Promise<void> {
  return new Promise((resolveSignal, rejectSignal) => {
    const shutdown = () => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      handle.close().then(resolveSignal, rejectSignal);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}

function parseIntFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`Invalid --${name} value "${raw}": expected non-negative integer.`);
  }
  return Number.parseInt(raw.trim(), 10);
}

/**
 * Parses CLI arguments and executes one of `prep`, `verify`, `preview`, or `publish`.
 */
export async function runCli(argv: string[], options?: CliOptions): Promise<number> {
  const io = options?.io ?? DEFAULT_IO;
  const command = argv[0];

  if (!command || command === "-h" || command === "--help") {
    io.stdout(USAGE.trimEnd());
    return 0;
  }

  const rest = argv.slice(1);
  if (rest.includes("-h") || rest.includes("--help")) {
    io.stdout(USAGE.trimEnd());
    return 0;
  }

  try {
    switch (command) {
      case "prep": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          strict: true,
          options: {
            out: { type: "string" },
            service: { type: "string" },
            dpi: { type: "string" },
            llm: { type: "boolean", default: false },
          },
        });
        const pdfPath = parsed.positionals[0];
        if (!pdfPath) {
          io.stderr(
            "Usage: choir-ingest prep <pdfPath> [--out <dir>] [--service <name>] [--dpi 300] [--llm]",
          );
          return 1;
        }
        const result = await prepPdf(
          {
            pdfPath,
            outDir: parsed.values.out,
            service: parsed.values.service,
            dpi: parseIntFlag(parsed.values.dpi, "dpi"),
            llm: parsed.values.llm,
          },
          options?.prepDeps,
        );
        io.stdout(
          `Prepared ${result.pages.length} page(s) in ${result.outDir}\n` +
            `  manifest: ${result.manifestPath}\n` +
            `  t3 task:  ${result.taskPath}` +
            (result.generatedSongFiles.length > 0
              ? `\n  llm songs: ${result.generatedSongFiles.join(", ")}`
              : ""),
        );
        return 0;
      }

      case "verify": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          strict: true,
          options: {
            "fix-hints": { type: "boolean", default: false },
          },
        });
        const targetPath = parsed.positionals[0];
        if (!targetPath) {
          io.stderr("Usage: choir-ingest verify <targetPath> [--fix-hints]");
          return 1;
        }
        const result = await verifySongs({
          targetPath,
          fixHints: parsed.values["fix-hints"],
        });
        io.stdout(result.summaryText);
        return result.exitCode;
      }

      case "preview": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          strict: true,
          options: {
            port: { type: "string" },
          },
        });
        const dir = parsed.positionals[0];
        if (!dir) {
          io.stderr("Usage: choir-ingest preview <dir> [--port 4173]");
          return 1;
        }
        const handle = await startPreviewServer({
          dir,
          port: parseIntFlag(parsed.values.port, "port"),
        });
        io.stdout(`choir-ingest QA preview running at ${handle.url}`);
        const waiter = options?.waitForPreviewShutdown ?? waitForProcessSignal;
        await waiter(handle);
        return 0;
      }

      case "publish": {
        const parsed = parseArgs({
          args: rest,
          allowPositionals: true,
          strict: true,
          options: {
            service: { type: "string" },
            date: { type: "string" },
            slug: { type: "string" },
            current: { type: "boolean", default: false },
            url: { type: "string" },
            token: { type: "string" },
            local: { type: "boolean", default: false },
            "persist-to": { type: "string" },
          },
        });
        const dir = parsed.positionals[0];
        const serviceLabel = parsed.values.service;
        const serviceDate = parsed.values.date;
        if (!dir || !serviceLabel || !serviceDate) {
          io.stderr(
            "Usage: choir-ingest publish <dir> --service <label> --date <YYYY-MM-DD> [--slug <slug>] [--current] [--url <workerUrl> --token <token>] [--local]",
          );
          return 1;
        }
        const result = await publishService(
          {
            dir,
            serviceLabel,
            serviceDate,
            slug: parsed.values.slug,
            makeCurrent: parsed.values.current,
            workerUrl: parsed.values.url ?? process.env.CHOIR_DIO_URL,
            token:
              parsed.values.token ??
              process.env.CHOIR_DIO_PUBLISH_TOKEN ??
              process.env.ADMIN_PUBLISH_TOKEN,
            local: parsed.values.local,
            persistTo: parsed.values["persist-to"],
          },
          options?.publishDeps,
        );
        io.stdout(
          `Published ${result.validatedCount} validated song(s) to ${result.payload.service_slug} (${result.mode} mode).`,
        );
        return 0;
      }

      default:
        io.stderr(`Unknown command "${command}".\n\n${USAGE.trimEnd()}`);
        return 1;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(message);
    return 1;
  }
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  const exitCode = await runCli(process.argv.slice(2));
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}
