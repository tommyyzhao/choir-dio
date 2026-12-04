import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { gzipSync } from "node:zlib";

interface FileMeasurement {
  path: string;
  rawBytes: number;
  gzipBytes: number;
}

interface BudgetRow {
  label: string;
  actualBytes: number;
  budgetBytes: number;
  status: "PASS" | "FAIL" | "SKIP";
  note?: string;
}

const KIB = 1024;
const MIB = 1024 * 1024;

const BUDGETS = {
  clientJsMainGzipBytes: 85 * KIB,
  clientJsTotalGzipBytes: 85 * KIB,
  clientCssTotalGzipBytes: 20 * KIB,
  samplesRawTotalBytes: 1536 * KIB,
  workerGzipTotalBytes: Math.round(8.5 * MIB),
} as const;

function collectFiles(rootDir: string): string[] {
  if (!existsSync(rootDir)) {
    return [];
  }
  const results: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (!dir) continue;
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        results.push(fullPath);
      }
    }
  }
  results.sort();
  return results;
}

function measureFiles(rootDir: string, paths: string[]): FileMeasurement[] {
  return paths.map((filePath) => {
    const content = readFileSync(filePath);
    return {
      path: relative(rootDir, filePath),
      rawBytes: content.byteLength,
      gzipBytes: gzipSync(content).byteLength,
    };
  });
}

function formatSize(bytes: number): string {
  if (bytes >= MIB) {
    return `${(bytes / MIB).toFixed(2)} MiB`;
  }
  return `${(bytes / KIB).toFixed(2)} KiB`;
}

function printTable(rows: BudgetRow[]): void {
  const headers = ["Check", "Actual", "Budget", "Status"];
  const cells = rows.map((row) => [
    row.label,
    row.status === "SKIP" ? "-" : formatSize(row.actualBytes),
    formatSize(row.budgetBytes),
    row.note ? `${row.status} (${row.note})` : row.status,
  ]);

  const widths = headers.map((header, colIdx) => {
    const cellMax = cells.reduce((max, row) => Math.max(max, (row[colIdx] ?? "").length), 0);
    return Math.max(header.length, cellMax);
  });

  const formatRow = (cols: string[]) =>
    `| ${cols.map((col, idx) => col.padEnd(widths[idx] ?? 0)).join(" | ")} |`;

  const divider = `|-${widths.map((w) => "-".repeat(w)).join("-|-")}-|`;

  console.log(formatRow(headers));
  console.log(divider);
  for (const row of cells) {
    console.log(formatRow(row));
  }
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const clientOnly = args.has("--client-only");
  const requireWorker = args.has("--require-worker");

  if (clientOnly && requireWorker) {
    console.error("Cannot pass both --client-only and --require-worker.");
    process.exit(2);
  }

  const clientDir = join(process.cwd(), "dist", "client");
  if (!existsSync(clientDir)) {
    console.error("Missing dist/client directory. Run `pnpm build` first.");
    process.exit(1);
  }

  const clientFiles = collectFiles(clientDir);
  const jsFiles = clientFiles.filter((filePath) => {
    const ext = extname(filePath);
    return (ext === ".js" || ext === ".mjs") && !filePath.endsWith(".map");
  });
  const cssFiles = clientFiles.filter((filePath) => extname(filePath) === ".css");

  const jsMeasured = measureFiles(clientDir, jsFiles);
  const cssMeasured = measureFiles(clientDir, cssFiles);

  if (jsMeasured.length === 0) {
    console.error("No built JS files found under dist/client.");
    process.exit(1);
  }

  const mainJs = jsMeasured.reduce((largest, item) =>
    item.gzipBytes > largest.gzipBytes ? item : largest,
  );
  const totalJsGzip = jsMeasured.reduce((sum, item) => sum + item.gzipBytes, 0);
  const totalCssGzip = cssMeasured.reduce((sum, item) => sum + item.gzipBytes, 0);

  const samplesDir = join(process.cwd(), "public", "samples");
  const samplesExist = existsSync(samplesDir);
  const sampleFiles = samplesExist ? collectFiles(samplesDir) : [];
  const totalSamplesRaw = sampleFiles.reduce((sum, filePath) => sum + statSync(filePath).size, 0);

  const rows: BudgetRow[] = [
    {
      label: `Client main JS gzip (${mainJs.path})`,
      actualBytes: mainJs.gzipBytes,
      budgetBytes: BUDGETS.clientJsMainGzipBytes,
      status: mainJs.gzipBytes <= BUDGETS.clientJsMainGzipBytes ? "PASS" : "FAIL",
    },
    {
      label: `Client total JS gzip (${jsMeasured.length} file${jsMeasured.length === 1 ? "" : "s"})`,
      actualBytes: totalJsGzip,
      budgetBytes: BUDGETS.clientJsTotalGzipBytes,
      status: totalJsGzip <= BUDGETS.clientJsTotalGzipBytes ? "PASS" : "FAIL",
    },
    {
      label: `Client total CSS gzip (${cssMeasured.length} file${cssMeasured.length === 1 ? "" : "s"})`,
      actualBytes: totalCssGzip,
      budgetBytes: BUDGETS.clientCssTotalGzipBytes,
      status: totalCssGzip <= BUDGETS.clientCssTotalGzipBytes ? "PASS" : "FAIL",
    },
    {
      label: `Audio samples raw (${sampleFiles.length} file${sampleFiles.length === 1 ? "" : "s"})`,
      actualBytes: totalSamplesRaw,
      budgetBytes: BUDGETS.samplesRawTotalBytes,
      status:
        !samplesExist || sampleFiles.length === 0
          ? "FAIL"
          : totalSamplesRaw <= BUDGETS.samplesRawTotalBytes
            ? "PASS"
            : "FAIL",
      note: !samplesExist
        ? "public/samples missing"
        : sampleFiles.length === 0
          ? "no sample files"
          : undefined,
    },
  ];

  const dryRunDir = join(process.cwd(), ".wrangler", "dry-run");
  if (clientOnly) {
    rows.push({
      label: "Worker bundle gzip (.wrangler/dry-run)",
      actualBytes: 0,
      budgetBytes: BUDGETS.workerGzipTotalBytes,
      status: "SKIP",
      note: "--client-only",
    });
  } else if (!existsSync(dryRunDir)) {
    rows.push({
      label: "Worker bundle gzip (.wrangler/dry-run)",
      actualBytes: 0,
      budgetBytes: BUDGETS.workerGzipTotalBytes,
      status: requireWorker ? "FAIL" : "SKIP",
      note: requireWorker ? "missing dry-run output" : "dry-run absent",
    });
  } else {
    const workerFiles = collectFiles(dryRunDir).filter((filePath) => {
      const rel = relative(dryRunDir, filePath);
      return !rel.endsWith(".map") && rel !== "README.md";
    });
    const workerMeasured = measureFiles(dryRunDir, workerFiles);
    const totalWorkerGzip = workerMeasured.reduce((sum, item) => sum + item.gzipBytes, 0);
    rows.push({
      label: `Worker bundle gzip (${workerMeasured.length} file${workerMeasured.length === 1 ? "" : "s"})`,
      actualBytes: totalWorkerGzip,
      budgetBytes: BUDGETS.workerGzipTotalBytes,
      status:
        workerMeasured.length > 0 && totalWorkerGzip <= BUDGETS.workerGzipTotalBytes
          ? "PASS"
          : "FAIL",
      note: workerMeasured.length === 0 ? "no worker files" : undefined,
    });
  }

  printTable(rows);

  const hasFailure = rows.some((row) => row.status === "FAIL");
  if (hasFailure) {
    console.error("\nBundle size budget check FAILED.");
    process.exit(1);
  }
  console.log("\nAll checked bundle budgets passed.");
}

main();
