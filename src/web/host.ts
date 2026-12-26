import "./styles/app.css";
import { drawAura } from "./aura.js";
import { morph } from "./morph.js";
import { Sound } from "./sound.js";

declare const __CHOIR_DIO_APP_URL__: string;

type Value = string | number | boolean | null | object | undefined;
interface App {
  memory: WebAssembly.Memory;
  room(size: number): number;
  now(ms: number, audio: number, latency: number, known: boolean, hearing: boolean): void;
  start(first: number): void;
  event(first: number): number;
  pump(): void;
  frame(): number;
  hear(hz: number, sure: number, rms: number, echo: number, at: number, captured: number): void;
}

const root = document.getElementById("app") as HTMLElement;
const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector);
const read = new TextDecoder();
const write = new TextEncoder();
let app: App;

const bytes = (at: number, size: number) => new Uint8Array(app.memory.buffer, at, size);
const text = (at: number, size: number) => read.decode(bytes(at, size));

/** Puts two texts where the app reads them, and says where the second begins. */
function pass(a: string, b = ""): number {
  const [first, second] = [write.encode(a), write.encode(b)];
  const at = app.room(first.length + second.length);
  bytes(at, first.length).set(first);
  bytes(at + first.length, second.length).set(second);
  return first.length;
}

/** The app's own orders can cause events, such as a blur. Those wait, as do any before it starts. */
let busy = true;
const later: [Value[], string | undefined][] = [];
function call<T>(act: () => T): T {
  busy = true;
  app.now(performance.now(), ...sound.clock());
  try {
    return act();
  } finally {
    busy = false;
    const next = later.shift();
    if (next) send(...next);
  }
}

function send(event: Value[], body?: string): boolean {
  if (busy) {
    later.push([event, body]);
    return false;
  }
  return Boolean(call(() => app.event(pass(JSON.stringify(event), body))));
}

const sound = new Sound(send, (readings, now) =>
  call(() => {
    for (let i = 0; i < readings.length; i += 5) {
      const [hz, sure, rms, echo, at] = readings.subarray(i, i + 5) as unknown as number[];
      app.hear(hz as number, sure as number, rms as number, echo as number, at as number, now);
    }
  }),
);

// Drawing. The app writes a frame as numbers, and names colours, fonts and texts by number.

const words: string[] = [];
const measuring = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
let box: HTMLElement | null = null;
let layers: (HTMLCanvasElement | undefined)[] = [];
let marker: HTMLElement | null = null;
let slide: Animation | undefined;

function paint(layer: number, at: number, size: number): void {
  const c = layers[layer]?.getContext("2d");
  if (!c) return;
  const v = new Float32Array(app.memory.buffer, at, size);
  let i = 0;
  const n = () => v[i++] as number;
  const word = () => words[n()] as string;
  while (i < size) {
    // The numbers are those in rust/app/src/paint.rs.
    switch (n()) {
      case 1:
        c.save();
        break;
      case 2:
        c.restore();
        break;
      case 3:
        c.setTransform(n(), n(), n(), n(), n(), n());
        break;
      case 4:
        c.clearRect(n(), n(), n(), n());
        break;
      case 5:
        c.fillRect(n(), n(), n(), n());
        break;
      case 7:
        c.beginPath();
        break;
      case 9:
        c.moveTo(n(), n());
        break;
      case 10:
        c.lineTo(n(), n());
        break;
      case 11:
        c.quadraticCurveTo(n(), n(), n(), n());
        break;
      case 13:
        roundRect(c, n(), n(), n(), n(), n());
        break;
      case 14:
        c.fill();
        break;
      case 15:
        c.stroke();
        break;
      case 16:
        c.clip();
        break;
      case 17:
        c.rect(n(), n(), n(), n());
        break;
      case 18:
        c.lineWidth = n();
        break;
      case 19:
        c.globalAlpha = n();
        break;
      case 30:
        c.fillStyle = word();
        break;
      case 31:
        c.strokeStyle = word();
        break;
      case 32:
        c.font = word();
        break;
      case 33:
        c.textAlign = word() as CanvasTextAlign;
        break;
      case 34:
        c.textBaseline = word() as CanvasTextBaseline;
        break;
      case 35:
        c.lineCap = word() as CanvasLineCap;
        break;
      case 36:
        c.lineJoin = word() as CanvasLineJoin;
        break;
      case 40:
        c.fillText(word(), n(), n());
        break;
      case 41:
        c.fillText(word(), n(), n(), n());
        break;
    }
  }
}

/** iPads before iOS 16 have no `roundRect`. */
function roundRect(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  if (c.roundRect) return c.roundRect(x, y, w, h, r);
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

const shift = (px: number) => `translate3d(${-px}px,0,0)`;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

// The app's orders, by name.

const timers = new Map<string, number>();
function timer(name: string, ms: number, act: () => void): void {
  clearTimeout(timers.get(name));
  if (ms >= 0) timers.set(name, window.setTimeout(act, ms));
}

let pumping = 0;
let lock: { release(): Promise<void> } | null = null;
let playing = false;
async function stayAwake(): Promise<void> {
  if (playing && !lock && document.visibilityState === "visible") {
    lock = (await navigator.wakeLock?.request("screen").catch(() => null)) ?? null;
    lock && (lock as WakeLockSentinel).addEventListener("release", () => (lock = null));
  }
  if (!playing) await lock?.release().catch(() => {});
}

let raf = 0;
function frame(): void {
  cancelAnimationFrame(raf);
  timer("frame", -1, frame);
  raf = requestAnimationFrame(() => {
    raf = 0;
    const wait = call(() => app.frame());
    if (raf) return;
    if (wait === 0) frame();
    else timer("frame", wait, frame);
  });
}

/** Shows what was kept from last time at once, then the server's answer if it differs. */
async function ask(url: string): Promise<void> {
  // A song with its version in the address never changes. Any version will do until the newest is here.
  const fixed = url.includes("?v=");
  const kept = await globalThis.caches?.open("choir-dio-songs-v1").catch(() => undefined);
  const read = async (ignoreSearch: boolean) => (await kept?.match(url, { ignoreSearch }))?.text();
  const old = await read(!fixed).catch(() => undefined);
  if (old) send(["got", url], old);
  if (old && fixed) return;
  let said = "This could not be loaded. Please try again.";
  try {
    const answer = await fetch(url);
    const body = await answer.text();
    if (answer.ok) {
      if (body === old) return;
      send(["got", url], body);
      if (!kept) return;
      const keep = async () => {
        // Cache.put atomically replaces the same key. Retire older versions only once
        // the new copy fits, and never evict a newer one fetched by another tab.
        const prior = fixed ? await kept.keys(url, { ignoreSearch: true }) : [];
        await kept.put(url, new Response(body));
        for (const key of prior) {
          if (Number(new URL(key.url).searchParams.get("v")) < Number(url.split("?v=")[1]))
            await kept.delete(key);
        }
      };
      return await keep().catch(() => {}); // full
    }
    said = JSON.parse(body).error || said;
  } catch {
    // Without a network an older version of a song beats none.
    const older = !old && fixed && (await read(true).catch(() => undefined));
    if (older) return void send(["got", url], older);
    if (!navigator.onLine) said = "You are offline.";
  }
  if (!old) send(["failed", url], said);
}

interface Look {
  style: string;
  tone: string;
  color: string;
  vars: Record<string, string>;
  glow: number;
  back: number[];
  parts: number[][];
}
let look: Look;

let reply: unknown = null;
// biome-ignore lint/suspicious/noExplicitAny: arguments are the app's own
const orders: Record<string, (...args: any[]) => unknown> = {
  look(next: Look) {
    look = next;
    const { dataset, style } = document.documentElement;
    dataset.style = next.style;
    dataset.tone = next.tone;
    for (const [name, color] of Object.entries(next.vars)) style.setProperty(name, color);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next.color);
    aura();
  },
  store(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {} // full, or not allowed
  },
  get: ask,
  post(url: string, body: object) {
    const run = {
      ...body,
      client_run_id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    };
    const headers = { "content-type": "application/json" };
    fetch(url, { method: "POST", headers, body: JSON.stringify(run) }).catch(() => {});
  },
  go(path: string) {
    if (location.pathname !== path) history.pushState(null, "", path);
    scrollTo(0, 0);
  },
  timer: (name: string, ms: number) => timer(name, ms, () => send(["timer", name])),
  frame,
  pump(on: boolean) {
    clearInterval(pumping);
    if (on) pumping = window.setInterval(() => call(() => app.pump()), 25);
  },
  awake(on: boolean) {
    playing = on;
    void stayAwake();
  },
  focus(selector: string) {
    const el = $<HTMLInputElement>(selector);
    el?.focus();
    el?.select?.();
  },
  html(selector: string, html: string) {
    const el = $(selector);
    if (el) el.innerHTML = html;
  },
  width(selector: string, percent: number) {
    const el = $(selector);
    if (el) el.style.width = `${percent}%`;
  },
  scroll(selector: string, share: number, smooth: boolean) {
    const el = $(selector);
    const top = Math.max(0, share * (el?.querySelector("svg")?.clientWidth ?? 0) - 6);
    if (!el || Math.abs(el.scrollTop - top) <= 16) return;
    el.scrollTo({ top, behavior: smooth && !calm.matches ? "smooth" : "auto" });
  },
  size(layer: number, width: number, height: number, css: number | null) {
    const canvas = layers[layer];
    if (!canvas) return;
    canvas.width = width;
    canvas.height = height;
    if (css !== null) canvas.style.width = `${css}px`;
  },
  still() {
    slide?.cancel();
    slide = undefined;
  },
  shift(px: number) {
    if (box) box.style.transform = shift(px);
  },
  slide(from: number, to: number, duration: number, start: number) {
    if (!box) return;
    box.style.transform = shift(from);
    slide = box.animate([{ transform: shift(from) }, { transform: shift(to) }], {
      duration,
      fill: "both",
    });
    slide.startTime = start;
  },
  shown(on: boolean) {
    if (marker) marker.hidden = !on;
  },
  marker(name: "transform" | "color" | "borderColor" | "opacity", value: string) {
    if (marker) marker.style[name] = value;
  },
  tag(name: string, value: string) {
    if (marker) marker.dataset[name] = value;
  },
  octave(words: string) {
    if (marker?.firstElementChild) marker.firstElementChild.textContent = words;
  },
  reply: (value: unknown) => (reply = value),
  wake: () => sound.wake(),
  unlock: () => sound.unlock(),
  mixer: (...message: unknown[]) => sound.mix(message),
  list: (timbre: string) => sound.list(timbre),
  load: (...job: Parameters<Sound["load"]>) => sound.load(...job),
  mic: (device: string, byHand: boolean) => sound.open(device, byHand),
  "mic-off": () => sound.close(),
  "mic-allowed": () => sound.allowed(),
  devices: () => sound.devices(),
  quiet: (on: boolean) => sound.quiet(on),
};

function aura(): void {
  const canvas = $<HTMLCanvasElement>("[data-aura]");
  if (canvas && look && !drawAura(canvas, look)) setTimeout(() => send(["no-webgl"]));
}

// What changes size tells the app.
const sizes = new ResizeObserver((entries) => {
  for (const { target } of entries) {
    const el = target as HTMLElement;
    if (el.dataset.aura !== undefined) aura();
    else if (el.isConnected && el.clientWidth && el.clientHeight) {
      send(["size", el.dataset.size, el.clientWidth, el.clientHeight, devicePixelRatio || 1]);
    }
  }
});
const watched = new WeakSet<Element>();

function page(html: string): void {
  const next = document.createElement("template");
  next.innerHTML = html;
  morph(root, next.content);
  for (const el of root.querySelectorAll<HTMLElement>("[data-size], [data-aura]")) {
    if (watched.has(el)) continue;
    watched.add(el);
    sizes.observe(el);
  }
  const dial = $("[data-drag=dial]");
  if (dial && !watched.has(dial)) {
    watched.add(dial);
    dial.addEventListener("wheel", turn, { passive: false });
  }
  const scroller = $(".stage-scroll");
  if (scroller === box) return;
  box = scroller;
  slide = undefined;
  const [strip, ink] = box?.querySelectorAll("canvas") ?? [];
  layers = [$<HTMLCanvasElement>(".stage-scroll + canvas") ?? undefined, strip, ink];
  marker = $(".pitch-marker");
}

function turn(event: WheelEvent): void {
  event.preventDefault();
  const { deltaX: x, deltaY: y } = event;
  const by = Math.abs(y) >= Math.abs(x) ? -y : x;
  if (by) send(["wheel", by, event.shiftKey]);
}

// What the singer does.

const near = (event: Event, selector: string) =>
  event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;

document.addEventListener("click", (event) => {
  const el = near(event, "[data-do]");
  if (!el) return;
  const r = (el.querySelector("svg") ?? el).getBoundingClientRect();
  // Else the space bar would press it again instead of starting the music.
  if (event.detail) el.blur();
  const share = [(event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height];
  send(["do", el.dataset.do, event.detail === 0, event.shiftKey, ...share]);
});
document.addEventListener("input", (event) => {
  const el = near(event, "[data-in]") as HTMLInputElement | null;
  if (el) send(["in", el.dataset.in, el.value, Boolean(el.checked)]);
});
document.addEventListener("focusout", (event) => {
  if (near(event, "[data-in=bpm]")) send(["blur"]);
});
document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const kind = near(event, "input, textarea, select")
    ? "field"
    : near(event, "button, a, [role=button]") && "button";
  const area = near(event, "[data-area]")?.dataset.area;
  if (send(["key", event.key, event.code, event.shiftKey, kind, area])) event.preventDefault();
});

let held: HTMLElement | null = null;
/** Other fingers do not move what this one holds. */
let finger = 0;
function drag(phase: string, event: PointerEvent): void {
  if (!held || event.pointerId !== finger) return;
  const r = held.getBoundingClientRect();
  const dial = held.dataset.drag === "dial";
  const x = event.clientX - r.left - (dial ? r.width / 2 : 0);
  const y = event.clientY - r.top - (dial ? r.height / 2 : 0);
  send(["drag", held.dataset.drag, phase, x, y, Boolean(near(event, "[data-bpm-center]"))]);
}
document.addEventListener("pointerdown", (event) => {
  // The microphone's own button tells "wake up" from "off" itself.
  if (!near(event, "[data-do=mic]")) sound.stir();
  send(["press", near(event, "[data-area]")?.dataset.area]);
  const el = near(event, "[data-drag]");
  if (!el || held || event.button !== 0 || near(event, "input")) return;
  held = el;
  finger = event.pointerId;
  el.setPointerCapture(event.pointerId);
  if (!near(event, "[data-bpm-center]")) el.focus();
  drag("down", event);
});
document.addEventListener("pointermove", (event) => drag("move", event));
for (const [name, phase] of [
  ["pointerup", "up"],
  ["pointercancel", "cancel"],
] as const) {
  document.addEventListener(name, (event) => {
    drag(phase, event);
    if (event.pointerId === finger) held = null;
  });
}
const mouse = matchMedia("(hover: hover) and (pointer: fine)");
for (const [name, inside] of [
  ["mouseover", true],
  ["mouseout", false],
] as const) {
  document.addEventListener(name, (event) => {
    const el = near(event, "[data-hover]");
    const from = event.relatedTarget;
    if (!el || !mouse.matches || (from instanceof Node && el.contains(from))) return;
    send(["hover", el.dataset.hover, inside]);
  });
}

const path = () => {
  try {
    return decodeURIComponent(location.pathname);
  } catch {
    return location.pathname;
  }
};
addEventListener("popstate", () => send(["path", path()]));
let left = Date.now();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    left = Date.now();
    send(["hidden"]);
  } else if (path() === "/" && Date.now() - left > 3_600_000)
    location.reload(); // maybe the next service by now
  else void stayAwake();
});
const night = matchMedia("(prefers-color-scheme: dark)");
night.addEventListener("change", () => send(["tone", night.matches]));

const tests = {
  getState() {
    send(["test", "state"]);
    return reply;
  },
  seekBeat: (beat: number) => void send(["test", "seek", beat]),
  emitPitchFrame: (frame: object) => void send(["test", "sing", frame]),
  simulateRunEnd: async (samples: object[] = []) => void send(["test", "end", samples]),
};
Object.assign(window, { __choirDioTest: tests });

const host = {
  measure(font: number, fontSize: number, at: number, size: number) {
    measuring.font = text(font, fontSize);
    return measuring.measureText(text(at, size)).width;
  },
  page: (at: number, size: number) => page(text(at, size)),
  orders(at: number, size: number) {
    for (const [name, ...args] of JSON.parse(text(at, size))) orders[name]?.(...args);
  },
  word: (at: number, size: number) => words.push(text(at, size)),
  paint,
};

const { instance } = await WebAssembly.instantiateStreaming(fetch(__CHOIR_DIO_APP_URL__), {
  host,
}).catch((error) => {
  root.textContent = "Choirdio could not load. Check your connection, then reload the page.";
  throw error;
});
app = instance.exports as unknown as App;
let store = {};
try {
  store = { ...localStorage };
} catch {} // not allowed: nothing is remembered
const about = {
  store,
  path: path(),
  dark: night.matches,
  id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
  epoch: performance.timeOrigin,
};
call(() => app.start(pass(JSON.stringify(about))));
const worker = navigator.serviceWorker;
// A new version took over. Show it at once on the home page; a song in rehearsal is left alone.
if (worker?.controller) {
  worker.addEventListener(
    "controllerchange",
    () => location.pathname === "/" && location.reload(),
    {
      once: true,
    },
  );
}
worker?.register("/sw.js").catch(() => {});
