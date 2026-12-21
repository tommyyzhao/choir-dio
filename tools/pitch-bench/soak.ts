// Process 20 minutes through an actual browser AudioWorklet. Offline rendering checks
// every hop, including long-run cursor wrap. It cannot detect hardware underruns.
import { chromium, webkit } from "@playwright/test";
import { servePilot } from "./pilot-server";

const server = await servePilot(0);
try {
  const results = [];
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      for (const rate of [48000, 44100]) {
        const page = await browser.newPage();
        await page.goto(server.url.href);
        const row = await page.evaluate(async (sr) => {
          const seconds = 1200;
          const length = sr * seconds;
          const ctx = new OfflineAudioContext(1, length, sr);
          const kernel = await WebAssembly.compile(await (await fetch("/yin.wasm")).arrayBuffer());
          await ctx.audioWorklet.addModule("/worklet.js");
          const node = new AudioWorkletNode(ctx, "choir-dio-yin", {
            processorOptions: { hopSize: 256, kernel },
          });
          const tone = ctx.createOscillator();
          tone.frequency.value = 220;
          tone.connect(node).connect(ctx.destination);
          const expected =
            Math.floor((1 + Math.floor((Math.ceil(length / 128) * 128 - 2048) / 256)) / 2) * 2;
          let simd = false,
            readings = 0,
            gaps = 0,
            wrong = 0;
          const received = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(Error("Missing worklet frames at " + readings + "/" + expected)),
              90000,
            );
            node.onprocessorerror = () => reject(Error("Processor failed"));
            node.port.onmessage = ({ data }) => {
              if (data === "simd") {
                simd = true;
                return;
              }
              for (let i = 0; i < data.length; i += 4) {
                if (!(Math.abs(data[i] - 220) < 0.1)) wrong++;
                if (Math.round(data[i + 3] * sr) !== 1024 + 256 * readings) gaps++;
                readings++;
              }
              if (readings === expected) {
                clearTimeout(timer);
                resolve();
              }
            };
          });
          tone.start(0);
          const start = performance.now();
          await Promise.all([ctx.startRendering(), received]);
          return {
            sr,
            seconds,
            readings,
            expected,
            simd,
            gaps,
            wrong,
            wallSec: (performance.now() - start) / 1000,
          };
        }, rate);
        results.push({ engine: engine.name(), ...row });
        console.error(engine.name(), rate, row.readings, row.gaps, row.wrong);
        await page.close();
        if (!row.simd || row.gaps || row.wrong || row.expected !== row.readings)
          throw Error("Soak failed");
      }
    } finally {
      await browser.close();
    }
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  server.stop(true);
}
