import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import preact from "@preact/preset-vite";
import { defineConfig, type Plugin } from "vite";

function swBuildStampPlugin(): Plugin {
  const outDir = resolve("dist/client");
  return {
    name: "choir-dio-sw-build-stamp",
    apply: "build",
    closeBundle() {
      const swPath = join(outDir, "sw.js");
      if (!existsSync(swPath)) return;

      const assetsDir = join(outDir, "assets");
      const assetFiles = existsSync(assetsDir) ? readdirSync(assetsDir).sort() : [];
      const hash = createHash("sha256");

      const hashedInputs = [
        "index.html",
        "manifest.webmanifest",
        "brand/saint-pauls-cross.png",
        ...assetFiles.map((f) => `assets/${f}`),
      ];
      for (const rel of hashedInputs) {
        const full = join(outDir, rel);
        if (!existsSync(full)) continue;
        hash.update(rel);
        hash.update(readFileSync(full));
      }

      const buildVersion = hash.digest("hex").slice(0, 12);
      const shellUrls = [
        "/",
        ...hashedInputs.filter((rel) => rel !== "index.html").map((rel) => `/${rel}`),
      ];
      const swSource = readFileSync(swPath, "utf8")
        .replace("__CHOIR_DIO_SW_VERSION__", buildVersion)
        .replace(
          'const SHELL_URLS = ["/", "/manifest.webmanifest"];',
          `const SHELL_URLS = ${JSON.stringify(shellUrls)};`,
        );

      writeFileSync(swPath, swSource, "utf8");
    },
  };
}

export default defineConfig({
  plugins: [preact(), swBuildStampPlugin()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    target: "es2022",
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/samples": "http://127.0.0.1:8787",
    },
  },
});
