import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SongScore } from "../../src/shared/baml.js";
import { prepPdf } from "../../tools/choir-ingest/prep.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("choir-ingest prep", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "choir-ingest-prep-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("invokes pdftoppm via runner seam, writes zero-padded pages, manifest.json, and T3_TASK.md", async () => {
    const workDir = await makeTempDir();
    const pdfPath = join(workDir, "Advent 2.pdf");
    const outDir = join(workDir, "out");
    await writeFile(pdfPath, "%PDF-1.4\n%fake\n", "utf8");

    const calls: Array<{ command: string; args: string[] }> = [];
    const result = await prepPdf(
      { pdfPath, outDir, service: "Advent 2", dpi: 300 },
      {
        runCommand: async (command, args) => {
          calls.push({ command, args });
          const prefix = args[4];
          if (!prefix) throw new Error("Missing pdftoppm output prefix");
          await writeFile(`${prefix}-2.png`, TINY_PNG);
          await writeFile(`${prefix}-1.png`, TINY_PNG);
          await writeFile(`${prefix}-10.png`, TINY_PNG);
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe("pdftoppm");
    expect(calls[0]?.args).toEqual(["-png", "-r", "300", pdfPath, join(outDir, "pages", "page")]);

    expect(result.pages).toEqual(["pages/page-01.png", "pages/page-02.png", "pages/page-10.png"]);

    const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
    expect(manifest.serviceLabel).toBe("Advent 2");
    expect(manifest.serviceSlug).toBe("advent-2");
    expect(manifest.dpi).toBe(300);
    expect(manifest.pages).toHaveLength(3);
    expect(manifest.pages[0]?.file).toBe("pages/page-01.png");

    const taskMd = await readFile(result.taskPath, "utf8");
    expect(taskMd).toContain("baml_src/schema.baml");
    expect(taskMd).toContain("baml_src/ingest.baml");
    expect(taskMd).toContain("pages/page-01.png");
    expect(taskMd).toContain("Advent 2");
  });

  it("supports --llm extraction mode via injectable extractPage seam", async () => {
    const workDir = await makeTempDir();
    const pdfPath = join(workDir, "Service.pdf");
    const outDir = join(workDir, "out");
    await writeFile(pdfPath, "%PDF-1.4\n%fake\n", "utf8");

    const fixture = JSON.parse(
      await readFile(resolve(process.cwd(), "fixtures/old-hundredth.json"), "utf8"),
    ) as SongScore;

    const extractCalls: Array<{
      pageNumber: number;
      mimeType: string;
      serviceHint?: string | null;
    }> = [];

    const result = await prepPdf(
      { pdfPath, outDir, service: "Advent 3", llm: true },
      {
        runCommand: async (_command, args) => {
          const prefix = args[4];
          if (!prefix) throw new Error("Missing prefix");
          await writeFile(`${prefix}-1.png`, TINY_PNG);
          return { exitCode: 0, stdout: "", stderr: "" };
        },
        extractPage: async (input) => {
          extractCalls.push({
            pageNumber: input.pageNumber,
            mimeType: input.mimeType,
            serviceHint: input.serviceHint,
          });
          expect(input.base64).toBe(TINY_PNG.toString("base64"));
          return fixture;
        },
      },
    );

    expect(extractCalls).toEqual([
      { pageNumber: 1, mimeType: "image/png", serviceHint: "Advent 3" },
    ]);
    expect(result.generatedSongFiles).toEqual(["songs/old-hundredth.json"]);
    expect(result.llmExtractions[0]?.report.is_valid).toBe(true);
    expect(result.manifest.songs[0]?.slug).toBe("old-hundredth");

    const saved = JSON.parse(
      await readFile(join(outDir, "songs", "old-hundredth.json"), "utf8"),
    ) as SongScore;
    expect(saved.title).toBe(fixture.title);
  });

  it("rejects missing PDF files and failed pdftoppm runs", async () => {
    const workDir = await makeTempDir();
    await expect(prepPdf({ pdfPath: join(workDir, "missing.pdf") })).rejects.toThrow(/not found/i);

    const pdfPath = join(workDir, "broken.pdf");
    await writeFile(pdfPath, "%PDF-1.4", "utf8");
    await expect(
      prepPdf(
        { pdfPath, outDir: join(workDir, "out") },
        {
          runCommand: async () => ({ exitCode: 2, stdout: "", stderr: "Syntax Error: Bad PDF" }),
        },
      ),
    ).rejects.toThrow(/Syntax Error: Bad PDF/);
  });
});
