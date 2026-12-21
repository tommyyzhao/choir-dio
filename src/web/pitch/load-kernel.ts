declare const __CHOIR_DIO_KERNEL_URL__: string;
let compiled: Promise<WebAssembly.Module | undefined> | undefined;
export function loadKernel() {
  if (typeof window === "undefined") return;
  compiled ??= (async () => {
    const url =
      typeof __CHOIR_DIO_KERNEL_URL__ === "string"
        ? __CHOIR_DIO_KERNEL_URL__
        : new URL("./yin.wasm", import.meta.url);
    const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (response.ok) return await WebAssembly.compile(await response.arrayBuffer());
  })().catch((error) => {
    console.warn("Pitch kernel unavailable", String(error));
    return undefined;
  });
  return compiled;
}
