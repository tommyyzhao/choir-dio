import { resolve } from "node:path";
import { chromium, webkit } from "@playwright/test";

async function bundle(entry: string) {
  const b = await Bun.build({
    entrypoints: [resolve(entry)],
    target: "browser",
    minify: true,
    define: { __CHOIR_DIO_WORKLET_URL__: '"/worklet.js"' },
  });
  if (!b.success || !b.outputs[0]) throw Error(b.logs.join("\n"));
  return b.outputs[0].text();
}
const manual = process.argv.includes("--local");
const mic = process.argv.includes("--mic");
const localPage = `<meta name=viewport content="width=device-width,initial-scale=1">
<title>Choir Dio • Acoustic check</title>
<style>body{font:18px system-ui;margin:3rem auto;max-width:36rem;color:#203841;padding:1rem}button{font:inherit;background:#006157;color:white;padding:.8rem;border:none;border-radius:.5rem}canvas{position:absolute;top:0;left:0}canvas:last-child{left:69px}</style>
<h1>Acoustic timing check</h1>
<p>Play three brief tones through your speakers and listen through your microphone for two seconds. Only timing results and audio settings appear here. No audio is saved or uploaded.</p>
<button>Start microphone check</button><pre></pre>
<script type=module>
import "/trial.js"
document.querySelector("button").onclick=async event=>{
 event.target.disabled=true
 const out=document.querySelector("pre")
 try{
 const result=await window.trial({mic:true,rate:48000})
 out.textContent=JSON.stringify(result,null,2)
 document.querySelector("h1").textContent="Check complete"
 }catch(e){out.textContent=String(e)}
 finally{document.querySelectorAll("canvas").forEach(c=>c.remove())}
}
</script>`;
const trial = await bundle("tools/pitch-bench/trial.ts");
const worklet = await bundle("src/web/pitch/yin-worklet.ts");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (manual && path === "/")
      return new Response(localPage, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (path === "/")
      return new Response(
        '<style>canvas{position:absolute;top:0;left:0}canvas:last-child{left:69px}</style><button>Start</button><script type="module" src="/trial.js"></script>',
        { headers: { "Content-Type": "text/html" } },
      );
    if (path !== "/trial.js" && path !== "/worklet.js") return new Response(null, { status: 404 });
    return new Response(path === "/trial.js" ? trial : worklet, {
      headers: { "Content-Type": "application/javascript" },
    });
  },
});
if (manual) {
  console.log(server.url.href);
} else
  try {
    const results = [];
    for (const engine of mic ? [chromium] : [chromium, webkit]) {
      const browser = await engine.launch(mic ? { channel: "chrome", headless: false } : {});
      try {
        for (const rate of mic ? [48000] : [48000, 44100]) {
          const page = await browser.newPage();
          if (mic)
            await page.context().grantPermissions(["microphone"], { origin: server.url.origin });
          page.on("pageerror", console.error);
          await page.goto(server.url.href);
          await page.evaluate(
            (opts) => {
              const button = document.querySelector("button");
              if (!button) throw Error("Missing button");
              button.onclick = () => {
                window.done = window.trial(opts);
              };
            },
            { rate, mic },
          );
          await page.locator("button").click();
          const row = await page.evaluate(() =>
            Promise.race([
              window.done,
              new Promise<never>((_, reject) =>
                setTimeout(
                  () => reject(Error("Trial timed out, check microphone permission")),
                  60000,
                ),
              ),
            ]),
          );
          if (!mic && row.draw.missed === row.draw.eligible)
            throw Error("Positive control failed, no correct orb");
          const kernel = mic ? undefined : await page.evaluate((sr) => window.kernel(sr), row.sr);
          results.push({ engine: engine.name(), version: browser.version(), ...row, kernel });
          await page.close();
        }
      } finally {
        await browser.close();
      }
    }
    console.log(JSON.stringify(results, null, 2));
  } finally {
    server.stop(true);
  }
