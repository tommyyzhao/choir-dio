import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SongScore, ValidationReport } from "../../src/shared/baml.js";
import { startPreviewServer } from "../../tools/choir-ingest/preview.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("choir-ingest preview", () => {
  const tempDirs: string[] = [];

  async function makeWorkspace(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "choir-ingest-preview-"));
    tempDirs.push(dir);
    await mkdir(join(dir, "pages"), { recursive: true });
    await mkdir(join(dir, "songs"), { recursive: true });
    await writeFile(join(dir, "pages", "page-01.png"), TINY_PNG);

    const validRaw = await readFile(resolve(process.cwd(), "fixtures/old-hundredth.json"), "utf8");
    await writeFile(join(dir, "songs", "old-hundredth.json"), validRaw, "utf8");

    const broken = JSON.parse(validRaw) as SongScore;
    broken.slug = "broken-song";
    broken.title = "Broken Test Hymn";
    if (broken.parts.Tenor[0]) {
      broken.parts.Tenor[0].midi = 92;
    }
    await writeFile(
      join(dir, "songs", "broken-song.json"),
      JSON.stringify(broken, null, 2),
      "utf8",
    );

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

  it("serves side-by-side HTML, PDF page PNGs, and live BAML QA routes, then closes cleanly", async () => {
    const dir = await makeWorkspace();
    const handle = await startPreviewServer({ dir, port: 0 });

    try {
      expect(handle.url.startsWith("http://127.0.0.1:")).toBe(true);

      const htmlRes = await fetch(`${handle.url}/`);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("choir-ingest Side-by-Side QA");
      expect(html).toContain("/api/qa/verify");
      expect(html).toContain("/api/qa/save");
      expect(html).toContain("/api/qa/approve");
      expect(html).toContain("Church Organ");
      expect(html).toContain("2-beat breath count-in");

      const pageRes = await fetch(`${handle.url}/pages/page-01.png`);
      expect(pageRes.status).toBe(200);
      expect(pageRes.headers.get("content-type")).toBe("image/png");
      const pageBytes = Buffer.from(await pageRes.arrayBuffer());
      expect(pageBytes.equals(TINY_PNG)).toBe(true);

      const traversalRes = await fetch(`${handle.url}/pages/..%2Fmanifest.json`);
      expect(traversalRes.status).toBe(400);

      const stateRes = await fetch(`${handle.url}/api/qa/state`);
      expect(stateRes.status).toBe(200);
      const state = (await stateRes.json()) as {
        pages: string[];
        songs: Array<{ slug: string; approved: boolean; report: ValidationReport }>;
      };
      expect(state.pages).toEqual(["page-01.png"]);
      expect(state.songs).toHaveLength(2);

      const validSong = state.songs.find((s) => s.slug === "old-hundredth");
      const brokenSong = state.songs.find((s) => s.slug === "broken-song");
      expect(validSong?.report.is_valid).toBe(true);
      expect(brokenSong?.report.is_valid).toBe(false);

      // Verify edited score via POST /api/qa/verify
      const validRaw = await readFile(
        resolve(process.cwd(), "fixtures/old-hundredth.json"),
        "utf8",
      );
      const edited = JSON.parse(validRaw) as SongScore;
      edited.default_bpm = 104;
      const verifyOk = await fetch(`${handle.url}/api/qa/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ score: edited }),
      });
      expect(verifyOk.status).toBe(200);
      const verifyOkBody = (await verifyOk.json()) as { ok: boolean; report: ValidationReport };
      expect(verifyOkBody.ok).toBe(true);

      // Save updated score + liturgicalRole via POST /api/qa/save
      const saveRes = await fetch(`${handle.url}/api/qa/save`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          file: "songs/old-hundredth.json",
          score: edited,
          liturgicalRole: "Procession",
        }),
      });
      expect(saveRes.status).toBe(200);
      const savedOnDisk = JSON.parse(
        await readFile(join(dir, "songs", "old-hundredth.json"), "utf8"),
      ) as SongScore;
      expect(savedOnDisk.default_bpm).toBe(104);

      // Refuse approval on invalid score
      const badApprove = await fetch(`${handle.url}/api/qa/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "broken-song", approved: true }),
      });
      expect(badApprove.status).toBe(422);

      // Approve valid score
      const goodApprove = await fetch(`${handle.url}/api/qa/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: "old-hundredth", approved: true }),
      });
      expect(goodApprove.status).toBe(200);
      const approveBody = (await goodApprove.json()) as { ok: boolean; approved: boolean };
      expect(approveBody.ok).toBe(true);
      expect(approveBody.approved).toBe(true);

      // Confirm persisted in state
      const stateAfter = (await (await fetch(`${handle.url}/api/qa/state`)).json()) as {
        songs: Array<{ slug: string; approved: boolean; liturgicalRole: string }>;
      };
      const updatedValid = stateAfter.songs.find((s) => s.slug === "old-hundredth");
      expect(updatedValid?.approved).toBe(true);
      expect(updatedValid?.liturgicalRole).toBe("Procession");
    } finally {
      await handle.close();
    }

    await expect(fetch(`${handle.url}/api/qa/state`)).rejects.toThrow();
  });
});
