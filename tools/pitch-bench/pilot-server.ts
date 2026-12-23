import { bundle } from "./bundle";

export async function servePilot(port = 46149) {
  const assets = new Map<string, [string | Blob, string]>([
    ["/", [Bun.file("tools/pitch-bench/pilot.html"), "text/html; charset=utf-8"]],
    ["/pilot.js", [await bundle("tools/pitch-bench/pilot.ts"), "application/javascript"]],
    [
      "/worklet.js",
      [await bundle("test/reference/pitch/yin-worklet.ts"), "application/javascript"],
    ],
    ["/yin.wasm", [Bun.file("src/web/pitch/yin.wasm"), "application/wasm"]],
  ]);
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch(req, server) {
      const asset = assets.get(new URL(req.url).pathname);
      if (!asset || req.method !== "GET" || req.headers.get("host") !== server.url.host)
        return new Response(null, { status: 404 });
      return new Response(asset[0], {
        headers: {
          "Content-Type": asset[1],
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          "Permissions-Policy": "microphone=(self), camera=()",
        },
      });
    },
  });
}
if (import.meta.main) console.log((await servePilot()).url.href);
