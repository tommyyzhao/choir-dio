import type { PartName } from "../../shared/baml.js";
import {
  applyPaletteToDocument,
  getVesperPalette,
  type PartPaletteScheme,
  setActivePalette,
} from "./palettes.js";

export type DesignStyleId =
  | "vesper-aura"
  | "dusk-echo"
  | "kawaii-chime"
  | "cathedral-glass"
  | "soft-enamel";

export type IconFamily = "critters" | "celestial" | "musical" | "botanical" | "plush";
export type AuraMode =
  | "mist-rings"
  | "dusk-interference"
  | "pastel-clouds"
  | "stained-caustics"
  | "enamel-fog";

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

const STYLE_STORAGE_KEY = "choir_dio_design_style_id";

export const LIGHT_STAGE_CANVAS_THEME: StageCanvasTheme = {
  isDark: false,
  background: "#FAF7FA",
  linen: "#F1ECF2",
  border: "#DDD4DF",
  ink: "#1E2233",
  inkMuted: "#5B6075",
  brass: "#8E6E33",
  slate: "#494696",
  sage: "#1E7A55",
  amber: "#C2801E",
  terracotta: "#B84448",
  neutralDot: "#828B97",
  gridScale: "rgba(30, 34, 51, 0.08)",
  gridFifth: "rgba(142, 110, 51, 0.22)",
  gridTonic: "rgba(73, 70, 150, 0.30)",
  measureLine: "rgba(30, 34, 51, 0.14)",
  beatTick: "rgba(30, 34, 51, 0.055)",
  loopWash: "rgba(142, 110, 51, 0.11)",
  loopBorder: "rgba(142, 110, 51, 0.45)",
  nowLine: "rgba(73, 70, 150, 0.72)",
  lyricHighlightBg: "rgba(190, 70, 104, 0.15)",
  labelHaloFill: "rgba(255, 252, 254, 0.92)",
  labelHaloBorder: "rgba(218, 206, 220, 0.85)",
};

const KAWAII_CANVAS_THEME: StageCanvasTheme = {
  ...LIGHT_STAGE_CANVAS_THEME,
  background: "#FDF8F6",
  linen: "#F7ECE8",
  border: "#E9D6D2",
  gridFifth: "rgba(190, 70, 104, 0.18)",
  gridTonic: "rgba(15, 118, 123, 0.26)",
  loopWash: "rgba(190, 70, 104, 0.09)",
  loopBorder: "rgba(190, 70, 104, 0.42)",
  nowLine: "rgba(15, 118, 123, 0.72)",
  lyricHighlightBg: "rgba(15, 118, 123, 0.14)",
};

const ENAMEL_CANVAS_THEME: StageCanvasTheme = {
  ...LIGHT_STAGE_CANVAS_THEME,
  background: "#F4F1F6",
  linen: "#EAE5EE",
  border: "#D5CDDC",
};

const DUSK_CANVAS_THEME: StageCanvasTheme = {
  isDark: true,
  background: "#12131D",
  linen: "#191B29",
  border: "rgba(220, 224, 245, 0.14)",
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
  gridTonic: "rgba(58, 208, 214, 0.34)",
  measureLine: "rgba(232, 236, 255, 0.16)",
  beatTick: "rgba(232, 236, 255, 0.05)",
  loopWash: "rgba(224, 185, 107, 0.12)",
  loopBorder: "rgba(224, 185, 107, 0.52)",
  nowLine: "rgba(58, 208, 214, 0.85)",
  lyricHighlightBg: "rgba(240, 110, 147, 0.22)",
  labelHaloFill: "rgba(22, 24, 36, 0.88)",
  labelHaloBorder: "rgba(143, 140, 240, 0.32)",
};

const CATHEDRAL_CANVAS_THEME: StageCanvasTheme = {
  ...DUSK_CANVAS_THEME,
  background: "#101524",
  linen: "#171D31",
  border: "rgba(186, 208, 245, 0.16)",
  gridTonic: "rgba(143, 140, 240, 0.34)",
  nowLine: "rgba(240, 110, 147, 0.82)",
};

export const DESIGN_STYLES: readonly DesignStyleSpec[] = [
  {
    id: "vesper-aura",
    name: "Vesper Mist & Critters",
    tagline: "Fuzzy pastel aura · Cozy choir critters · Liquid glass",
    summary: "Sunlit pearl canvas with silky acoustic rings and cute friendly choir mascots.",
    tone: "light",
    iconFamily: "critters",
    auraMode: "mist-rings",
    auraIntensity: 0.78,
    backdropRgb: [250 / 255, 247 / 255, 250 / 255],
    themeColor: "#FAF7FA",
    partNicknames: {
      Soprano: "Lark",
      Alto: "Dove",
      Tenor: "Fox",
      Bass: "Bear",
    },
    palette: getVesperPalette("light"),
    canvasTheme: LIGHT_STAGE_CANVAS_THEME,
  },
  {
    id: "dusk-echo",
    name: "Vesper Dusk",
    tagline: "Velvety charcoal · Glowing standing waves · Celestial",
    summary:
      "Direct vibe-inspo.mov serenity with luminous top/bottom interference halos on dark velvet.",
    tone: "dark",
    iconFamily: "celestial",
    auraMode: "dusk-interference",
    auraIntensity: 1.0,
    backdropRgb: [16 / 255, 17 / 255, 25 / 255],
    themeColor: "#101119",
    partNicknames: {
      Soprano: "Dawn Star",
      Alto: "Vesper Rose",
      Tenor: "Tide",
      Bass: "Moon",
    },
    palette: getVesperPalette("dark"),
    canvasTheme: DUSK_CANVAS_THEME,
  },
  {
    id: "kawaii-chime",
    name: "Choir Charms",
    tagline: "Warm cream clouds · Plump bouncy pills · Smiling notes",
    summary: "Cheerful blush parchment, smiling musical charms, and soft celebratory sparkles.",
    tone: "light",
    iconFamily: "musical",
    auraMode: "pastel-clouds",
    auraIntensity: 0.72,
    backdropRgb: [253 / 255, 248 / 255, 246 / 255],
    themeColor: "#FDF8F6",
    partNicknames: {
      Soprano: "Chime",
      Alto: "Duet",
      Tenor: "Lyre",
      Bass: "Organ",
    },
    palette: getVesperPalette("light"),
    canvasTheme: KAWAII_CANVAS_THEME,
  },
  {
    id: "cathedral-glass",
    name: "Stained-Glass Caustics",
    tagline: "Twilight indigo · Caustic shimmer · Botanical charms",
    summary: "Deep sanctuary night bathed in rose-gold and teal stained-glass light caustics.",
    tone: "dark",
    iconFamily: "botanical",
    auraMode: "stained-caustics",
    auraIntensity: 0.92,
    backdropRgb: [16 / 255, 21 / 255, 36 / 255],
    themeColor: "#101524",
    partNicknames: {
      Soprano: "Lark Wing",
      Alto: "Rosebud",
      Tenor: "River Reed",
      Bass: "Sanctuary Bell",
    },
    palette: getVesperPalette("dark"),
    canvasTheme: CATHEDRAL_CANVAS_THEME,
  },
  {
    id: "soft-enamel",
    name: "Plush Enamel",
    tagline: "Linen clay · Glazed porcelain depth · Plush gems",
    summary: "Whisper-soft linen with pillowy glazed-enamel controls and glossy jewel icons.",
    tone: "light",
    iconFamily: "plush",
    auraMode: "enamel-fog",
    auraIntensity: 0.65,
    backdropRgb: [243 / 255, 240 / 255, 245 / 255],
    themeColor: "#F3F0F5",
    partNicknames: {
      Soprano: "Crown Gem",
      Alto: "Heart Note",
      Tenor: "Wave Pearl",
      Bass: "Clef Anchor",
    },
    palette: getVesperPalette("light"),
    canvasTheme: ENAMEL_CANVAS_THEME,
  },
];

const DEFAULT_FALLBACK_STYLE = DESIGN_STYLES[0] as DesignStyleSpec;
export const DEFAULT_DESIGN_STYLE: DesignStyleSpec = DEFAULT_FALLBACK_STYLE;

export function getDesignStyleById(id: string | null | undefined): DesignStyleSpec {
  if (!id) return DEFAULT_DESIGN_STYLE;
  return DESIGN_STYLES.find((s) => s.id === id) ?? DEFAULT_DESIGN_STYLE;
}

function readStoredStyleId(): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(STYLE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

let activeStyle: DesignStyleSpec = getDesignStyleById(readStoredStyleId());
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
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(STYLE_STORAGE_KEY, next.id);
    }
  } catch {
    // Ignore storage errors.
  }
  setActivePalette(next.palette.id);
  applyDesignStyleToDocument(next);
  for (const listener of styleListeners) {
    listener(next);
  }
  return next;
}

export function subscribeDesignStyle(listener: (style: DesignStyleSpec) => void): () => void {
  styleListeners.add(listener);
  return () => {
    styleListeners.delete(listener);
  };
}
