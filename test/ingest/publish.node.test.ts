import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PublishPayload, SongScore } from "../../src/shared/baml.js";
import { runCli } from "../../tools/choir-ingest/cli.js";
import {
  buildPublishPayload,
  PublishValidationError,
  publishService,
} from "../../tools/choir-ingest/publish.js";
import type { PrepManifest } from "../../tools/choir-ingest/workspace.js";

async function loadFixture(name: string): Promise<SongScore> {
  const raw = await readFile(resolve(process.cwd(), "fixtures", name), "utf8");
  return JSON.parse(raw) as SongScore;
}

describe("choir-ingest publish & CLI", () => {
  const tempDirs: string[] = [];

  async function makeDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "choir-ingest-publish-"));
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

  it("refuses to publish when any song fails BAML validation", async () => {
    const dir = await makeDir();
    const valid = await loadFixture("old-hundredth.json");
    const broken = await loadFixture("o-come-o-come-emmanuel.json");
    if (broken.parts.Bass[0]) {
      broken.parts.Bass[0].duration_beat = 0.25;
    }

    await writeFile(join(dir, "01-valid.json"), JSON.stringify(valid), "utf8");
    await writeFile(join(dir, "02-broken.json"), JSON.stringify(broken), "utf8");
    await writeFile(join(dir, "03-malformed.json"), JSON.stringify({ nope: true }), "utf8");

    let fetchCalled = false;
    let commandCalled = false;

    await expect(
      publishService(
        {
          dir,
          serviceLabel: "Advent 2",
          serviceDate: "2026-12-06",
          workerUrl: "https://choir.example.com",
          token: "secret",
        },
        {
          fetchFn: async () => {
            fetchCalled = true;
            return new Response("{}", { status: 200 });
          },
          runCommand: async () => {
            commandCalled = true;
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
      ),
    ).rejects.toBeInstanceOf(PublishValidationError);

    expect(fetchCalled).toBe(false);
    expect(commandCalled).toBe(false);
  });

  it("builds PublishPayload preserving liturgical order from manifest.json", async () => {
    const dir = await makeDir();
    await mkdir(join(dir, "songs"), { recursive: true });

    const emmanuel = await loadFixture("o-come-o-come-emmanuel.json");
    const hundredth = await loadFixture("old-hundredth.json");
    const tallis = await loadFixture("if-ye-love-me.json");

    await writeFile(join(dir, "songs", "a-tallis.json"), JSON.stringify(tallis), "utf8");
    await writeFile(join(dir, "songs", "b-emmanuel.json"), JSON.stringify(emmanuel), "utf8");
    await writeFile(join(dir, "songs", "c-hundredth.json"), JSON.stringify(hundredth), "utf8");

    const manifest: PrepManifest = {
      version: 1,
      createdAt: "2026-12-04T12:00:00Z",
      serviceLabel: "Advent 2",
      serviceSlug: "advent-2",
      sourcePdf: "Advent 2.pdf",
      dpi: 300,
      pagesDir: "pages",
      songsDir: "songs",
      pages: [],
      songs: [
        {
          slug: emmanuel.slug,
          file: "songs/b-emmanuel.json",
          sortOrder: 1,
          liturgicalRole: "Procession",
          approved: true,
        },
        {
          slug: tallis.slug,
          file: "songs/a-tallis.json",
          sortOrder: 2,
          liturgicalRole: "Communion",
          approved: true,
        },
        {
          slug: hundredth.slug,
          file: "songs/c-hundredth.json",
          sortOrder: 3,
          liturgicalRole: "Closing",
          approved: true,
        },
      ],
    };
    await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

    const payload = await buildPublishPayload({
      dir,
      serviceLabel: "Advent 2",
      serviceDate: "2026-12-06",
      makeCurrent: true,
    });

    expect(payload.service_slug).toBe("advent-2");
    expect(payload.make_current).toBe(true);
    expect(payload.entries).toEqual([
      { song_slug: "o-come-o-come-emmanuel", sort_order: 1, liturgical_role: "Procession" },
      { song_slug: "if-ye-love-me", sort_order: 2, liturgical_role: "Communion" },
      { song_slug: "old-hundredth", sort_order: 3, liturgical_role: "Closing" },
    ]);
    expect(payload.songs.map((s) => s.slug)).toEqual([
      "o-come-o-come-emmanuel",
      "if-ye-love-me",
      "old-hundredth",
    ]);
  });

  it("POSTs PublishPayload with Bearer token in remote mode, only once every page check is clean", async () => {
    const dir = await makeDir();
    await cp(resolve(process.cwd(), "fixtures"), dir, { recursive: true });
    const captured: Array<{ url: string; auth: string | null; body: PublishPayload }> = [];
    const options = {
      dir,
      serviceLabel: "Advent 2",
      serviceDate: "2026-12-06",
      slug: "advent-2-sunday",
      makeCurrent: true,
      workerUrl: "https://choir-dio.workers.dev/",
      token: "top-secret-token",
    };
    const checks: Record<string, { sha256: string; open: string[] }> = {};
    for (const slug of ["o-come-o-come-emmanuel", "if-ye-love-me", "old-hundredth"]) {
      const bytes = await readFile(join(dir, `${slug}.json`));
      checks[slug] = { sha256: createHash("sha256").update(bytes).digest("hex"), open: [] };
    }
    const saveChecks = () => writeFile(join(dir, "page-check.json"), JSON.stringify(checks));
    const refuse = async () => {
      throw new Error("must not reach the network");
    };

    await expect(publishService(options, { fetchFn: refuse })).rejects.toThrow("not checked");
    checks["old-hundredth"]?.open.push("SA beat 4: ours G4x1, page A4x1");
    await saveChecks();
    await expect(publishService(options, { fetchFn: refuse })).rejects.toThrow("page A4x1");
    checks["old-hundredth"]?.open.pop();
    await saveChecks();

    const result = await publishService(options, {
      fetchFn: async (input, init) => {
        const headers = new Headers(init?.headers);
        captured.push({
          url: String(input),
          auth: headers.get("authorization"),
          body: JSON.parse(String(init?.body)) as PublishPayload,
        });
        return new Response(JSON.stringify({ ok: true, published: 3 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    expect(result.mode).toBe("remote");
    expect(result.validatedCount).toBe(3);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe("https://choir-dio.workers.dev/api/admin/publish");
    expect(captured[0]?.auth).toBe("Bearer top-secret-token");
    expect(captured[0]?.body.service_slug).toBe("advent-2-sunday");
    expect(captured[0]?.body.songs).toHaveLength(3);
  });

  it("publishes via local wrangler r2 + d1 seam in --local mode with escaped SQL", async () => {
    const dir = await makeDir();
    const score = await loadFixture("old-hundredth.json");
    score.title = "All People's Song";
    await writeFile(join(dir, "old-hundredth.json"), JSON.stringify(score), "utf8");

    const commands: Array<{ command: string; args: string[]; fileContent: string }> = [];
    const result = await publishService(
      {
        dir,
        serviceLabel: "Advent 2",
        serviceDate: "2026-12-06",
        makeCurrent: true,
        local: true,
      },
      {
        localVersion: 1,
        runCommand: async (command, args) => {
          const fileFlagIdx = args.indexOf("--file");
          const filePath = fileFlagIdx >= 0 ? args[fileFlagIdx + 1] : undefined;
          const fileContent = filePath ? await readFile(filePath, "utf8") : "";
          commands.push({ command, args, fileContent });
          return { exitCode: 0, stdout: "ok", stderr: "" };
        },
      },
    );

    expect(result.mode).toBe("local");
    expect(result.r2Keys).toEqual(["songs/old-hundredth/v1.json"]);
    expect(commands).toHaveLength(2);

    const r2Call = commands[0];
    expect(r2Call?.command).toBe("wrangler");
    expect(r2Call?.args.slice(0, 4)).toEqual([
      "r2",
      "object",
      "put",
      "choir-dio-assets/songs/old-hundredth/v1.json",
    ]);
    expect(r2Call?.args).toContain("--local");
    expect(JSON.parse(r2Call?.fileContent ?? "{}").slug).toBe("old-hundredth");

    const d1Call = commands[1];
    expect(d1Call?.command).toBe("wrangler");
    expect(d1Call?.args.slice(0, 5)).toEqual(["d1", "execute", "DB", "--local", "--yes"]);
    expect(d1Call?.fileContent).toContain("'All People''s Song'");
    expect(d1Call?.fileContent).toContain("INSERT INTO service_sets");
    expect(d1Call?.fileContent).toContain("INSERT INTO songs");
    expect(d1Call?.fileContent).toContain("INSERT INTO service_set_songs");
  });

  it("dispatches verify and publish cleanly through runCli", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const io = {
      stdout: (line: string) => stdout.push(line),
      stderr: (line: string) => stderr.push(line),
    };

    const verifyExit = await runCli(["verify", resolve(process.cwd(), "fixtures")], { io });
    expect(verifyExit).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join("\n")).toContain("Summary: 3/3 valid");

    const badVerifyExit = await runCli(["verify"], { io });
    expect(badVerifyExit).toBe(1);
  });
});
