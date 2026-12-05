import type { PartName } from "../../shared/baml.js";
import {
  applyPaletteToDocument,
  getVesperPalette,
  type PartPaletteScheme,
  setActivePalette,
} from "./palettes.js";

export type DesignStyleId =
  | "stained-sunlight"
  | "stained-rose-window"
  | "stained-clerestory"
  | "cathedral-glass";

export type IconFamily = "critters";
export type AuraMode = "sunlit-caustics" | "rose-window" | "clerestory-mist" | "stained-caustics";

export const CRITTER_NICKNAMES: Record<PartName, string> = {
  Soprano: "Lark",
  Alto: "Dove",
  Tenor: "Fox",
  Bass: "Bear",
};

export interface StageCanvasTheme {
  isDark: boolean;
  background: string;
  linen: string;
  border: string;
  ink: string;
  inkMuted: string;
  brass: string;
  slate: string;
  sage: string;
  amber: string;
  terracotta: string;
  neutralDot: string;
  gridScale: string;
  gridFifth: string;
  gridTonic: string;
  measureLine: string;
  beatTick: string;
  loopWash: string;
  loopBorder: string;
  nowLine: string;
  lyricHighlightBg: string;
  labelHaloFill: string;
  labelHaloBorder: string;
}

export interface DesignStyleSpec {
  id: DesignStyleId;
  name: string;
  tagline: string;
  summary: string;
  tone: "light" | "dark";
  iconFamily: IconFamily;
  auraMode: AuraMode;
  auraIntensity: number;
  backdropRgb: readonly [number, number, number];
  themeColor: string;
  partNicknames: Record<PartName, string>;
  palette: PartPaletteScheme;
  canvasTheme: StageCanvasTheme;
}

export const DEFAULT_LIGHT_STYLE_ID: DesignStyleId = "stained-sunlight";
export const CANONICAL_DARK_STYLE_ID: DesignStyleId = "cathedral-glass";

const STYLE_STORAGE_KEY = "choir_dio_design_style_id";
const LIGHT_STYLE_STORAGE_KEY = "choir_dio_light_style_id";

const BASE_LIGHT_CANVAS_THEME: StageCanvasTheme = {
  isDark: false,
  background: "#FBF8F3",
  linen: "#F2ECE3",
  border: "#E1D7CC",
  ink: "#1E2233",
  inkMuted: "#5B6075",
  brass: "#8E6E33",
  slate: "#494696",
  sage: "#1E7A55",
  amber: "#C2801E",
  terracotta: "#B84448",
  neutralDot: "#828B97",
  gridScale: "rgba(30, 34, 51, 0.08)",
  gridFifth: "rgba(182, 134, 54, 0.22)",
  gridTonic: "rgba(15, 118, 123, 0.28)",
  measureLine: "rgba(30, 34, 51, 0.14)",
  beatTick: "rgba(30, 34, 51, 0.055)",
  loopWash: "rgba(182, 134, 54, 0.11)",
  loopBorder: "rgba(182, 134, 54, 0.45)",
  nowLine: "rgba(190, 70, 104, 0.78)",
  lyricHighlightBg: "rgba(190, 70, 104, 0.15)",
  labelHaloFill: "rgba(255, 253, 249, 0.94)",
  labelHaloBorder: "rgba(216, 202, 190, 0.85)",
};

const SUNLIT_CANVAS_THEME: StageCanvasTheme = BASE_LIGHT_CANVAS_THEME;
export const LIGHT_STAGE_CANVAS_THEME: StageCanvasTheme = SUNLIT_CANVAS_THEME;

const ROSE_WINDOW_CANVAS_THEME: StageCanvasTheme = {
  ...BASE_LIGHT_CANVAS_THEME,
  background: "#F9F7FC",
  linen: "#EFEAF6",
  border: "#DDD3E8",
  gridFifth: "rgba(123, 63, 146, 0.20)",
  gridTonic: "rgba(190, 70, 104, 0.28)",
  nowLine: "rgba(123, 63, 146, 0.78)",
  labelHaloFill: "rgba(255, 252, 255, 0.94)",
  labelHaloBorder: "rgba(208, 194, 224, 0.85)",
};

const CLERESTORY_CANVAS_THEME: StageCanvasTheme = {
  ...BASE_LIGHT_CANVAS_THEME,
  background: "#F6F8FA",
  linen: "#EBF0F4",
  border: "#D5DFE8",
  gridFifth: "rgba(15, 118, 123, 0.18)",
  gridTonic: "rgba(42, 75, 141, 0.26)",
  nowLine: "rgba(15, 118, 123, 0.76)",
  labelHaloFill: "rgba(255, 255, 255, 0.94)",
  labelHaloBorder: "rgba(202, 214, 226, 0.85)",
};

const CATHEDRAL_CANVAS_THEME: StageCanvasTheme = {
  isDark: true,
  background: "#101524",
  linen: "#171D31",
  border: "rgba(186, 208, 245, 0.16)",
  ink: "#F4F2FA",
  inkMuted: "#A6ACCB",
  brass: "#E0B96B",
  slate: "#8F8CF0",
  sage: "#4CD49A",
  amber: "#F0AE4A",
  terracotta: "#F06E76",
  neutralDot: "#9097B5",
  gridScale: "rgba(232, 236, 255, 0.075)",
  gridFifth: "rgba(224, 185, 107, 0.24)",
  gridTonic: "rgba(143, 140, 240, 0.34)",
  measureLine: "rgba(232, 236, 255, 0.16)",
  beatTick: "rgba(232, 236, 255, 0.05)",
  loopWash: "rgba(224, 185, 107, 0.12)",
  loopBorder: "rgba(224, 185, 107, 0.52)",
  nowLine: "rgba(240, 110, 147, 0.82)",
  lyricHighlightBg: "rgba(240, 110, 147, 0.22)",
  labelHaloFill: "rgba(22, 24, 36, 0.88)",
  labelHaloBorder: "rgba(143, 140, 240, 0.32)",
};

export const DESIGN_STYLES: readonly DesignStyleSpec[] = [
  {
    id: "stained-sunlight",
    name: "Sunlit Stained Glass",
    tagline: "Morning nave · Warm alabaster · Prismatic sunbeams",
    summary:
      "Warm sunlit stone washed in rose, teal, and honey-gold stained-glass light with frosted leaded cards.",
    tone: "light",
    iconFamily: "critters",
    auraMode: "sunlit-caustics",
    auraIntensity: 0.84,
    backdropRgb: [251 / 255, 248 / 255, 243 / 255],
    themeColor: "#FBF8F3",
    partNicknames: CRITTER_NICKNAMES,
    palette: getVesperPalette("light"),
    canvasTheme: SUNLIT_CANVAS_THEME,
  },
  {
    id: "stained-rose-window",
    name: "Rose Window Prism",
    tagline: "Luminous opal · Concentric jewel halos · Amethyst lead",
    summary:
      "Airy opal glass framed by shimmering rose-window refractions and luminous jewel-tinted bevels.",
    tone: "light",
    iconFamily: "critters",
    auraMode: "rose-window",
    auraIntensity: 0.82,
    backdropRgb: [249 / 255, 247 / 255, 252 / 255],
    themeColor: "#F9F7FC",
    partNicknames: CRITTER_NICKNAMES,
    palette: getVesperPalette("light"),
    canvasTheme: ROSE_WINDOW_CANVAS_THEME,
  },
  {
    id: "stained-clerestory",
    name: "Clerestory Mist",
    tagline: "Whisper-quiet daylight · Dew limestone · Feathered haze",
    summary:
      "Ultra-soft high-key daylight caustics on cool cathedral stone for serene, distraction-free reading.",
    tone: "light",
    iconFamily: "critters",
    auraMode: "clerestory-mist",
    auraIntensity: 0.7,
    backdropRgb: [246 / 255, 248 / 255, 250 / 255],
    themeColor: "#F6F8FA",
    partNicknames: CRITTER_NICKNAMES,
    palette: getVesperPalette("light"),
    canvasTheme: CLERESTORY_CANVAS_THEME,
  },
  {
    id: "cathedral-glass",
    name: "Stained-Glass Caustics",
    tagline: "Canonical dark · Twilight indigo · Glowing caustics",
    summary:
      "Deep sanctuary night bathed in luminous Vesper Rose, teal, and warm gold stained-glass caustics.",
    tone: "dark",
    iconFamily: "critters",
    auraMode: "stained-caustics",
    auraIntensity: 0.96,
    backdropRgb: [16 / 255, 21 / 255, 36 / 255],
    themeColor: "#101524",
    partNicknames: CRITTER_NICKNAMES,
    palette: getVesperPalette("dark"),
    canvasTheme: CATHEDRAL_CANVAS_THEME,
  },
];

const LEGACY_STYLE_MIGRATIONS: Record<string, DesignStyleId> = {
  "dusk-echo": CANONICAL_DARK_STYLE_ID,
  "vesper-aura": DEFAULT_LIGHT_STYLE_ID,
  "kawaii-chime": DEFAULT_LIGHT_STYLE_ID,
  "soft-enamel": DEFAULT_LIGHT_STYLE_ID,
};

const DEFAULT_FALLBACK_STYLE = DESIGN_STYLES[0] as DesignStyleSpec;
export const DEFAULT_DESIGN_STYLE: DesignStyleSpec = DEFAULT_FALLBACK_STYLE;

export function getDesignStyleById(id: string | null | undefined): DesignStyleSpec {
  if (!id) return DEFAULT_DESIGN_STYLE;
  const normalized = LEGACY_STYLE_MIGRATIONS[id] ?? id;
  return DESIGN_STYLES.find((s) => s.id === normalized) ?? DEFAULT_DESIGN_STYLE;
}

function readStorage(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage errors.
  }
}

let activeStyle: DesignStyleSpec = getDesignStyleById(readStorage(STYLE_STORAGE_KEY));
const styleListeners = new Set<(style: DesignStyleSpec) => void>();

export function applyDesignStyleToDocument(style: DesignStyleSpec = activeStyle): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  document.documentElement.dataset.style = style.id;
  document.documentElement.dataset.tone = style.tone;
  applyPaletteToDocument(style.palette);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", style.themeColor);
  }
}

export function getActiveDesignStyle(): DesignStyleSpec {
  return activeStyle;
}

export function setActiveDesignStyle(id: DesignStyleId | string): DesignStyleSpec {
  const next = getDesignStyleById(id);
  activeStyle = next;
  writeStorage(STYLE_STORAGE_KEY, next.id);
  if (next.tone === "light") {
    writeStorage(LIGHT_STYLE_STORAGE_KEY, next.id);
  }
  setActivePalette(next.palette.id);
  applyDesignStyleToDocument(next);
  for (const listener of styleListeners) {
    listener(next);
  }
  return next;
}

export function toggleDesignTone(): DesignStyleSpec {
  if (activeStyle.tone === "dark") {
    const preferredLight = getDesignStyleById(readStorage(LIGHT_STYLE_STORAGE_KEY));
    const targetId = preferredLight.tone === "light" ? preferredLight.id : DEFAULT_LIGHT_STYLE_ID;
    return setActiveDesignStyle(targetId);
  }
  writeStorage(LIGHT_STYLE_STORAGE_KEY, activeStyle.id);
  return setActiveDesignStyle(CANONICAL_DARK_STYLE_ID);
}

export function subscribeDesignStyle(listener: (style: DesignStyleSpec) => void): () => void {
  styleListeners.add(listener);
  return () => {
    styleListeners.delete(listener);
  };
}
