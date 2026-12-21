import { resolve } from "node:path";
export async function bundle(entry: string) {
  const b = await Bun.build({
    entrypoints: [resolve(entry)],
    target: "browser",
    minify: true,
    define: { __CHOIR_DIO_WORKLET_URL__: '"/worklet.js"', __CHOIR_DIO_KERNEL_URL__: '"/yin.wasm"' },
  });
  if (!b.success || !b.outputs[0]) throw Error(b.logs.join("\n"));
  return b.outputs[0].text();
}
