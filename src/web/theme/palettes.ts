import type { PartName } from "../../shared/baml.js";

export interface PartColorTokens {
  main: string;
  soft: string;
  border: string;
  ribbonFill: string;
  ribbonActiveFill: string;
  ribbonStroke: string;
  ribbonCenter: string;
  otherFill: string;
  label: string;
  hueDeg: number;
}

export interface PartPaletteScheme {
  id: string;
  name: string;
  summary: string;
  parts: Record<PartName, PartColorTokens>;
}

const PALETTE_STORAGE_KEY = "choir_dio_palette_id";

function rgba(hex: string, alpha: number): string {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildTokens(main: string, label: string, hueDeg: number): PartColorTokens {
  return {
    main,
    soft: rgba(main, 0.12),
    border: rgba(main, 0.42),
    ribbonFill: rgba(main, 0.18),
    ribbonActiveFill: rgba(main, 0.32),
    ribbonStroke: rgba(main, 0.85),
    ribbonCenter: main,
    otherFill: main,
    label,
    hueDeg,
  };
}

export const PART_PALETTES: readonly PartPaletteScheme[] = [
  {
    id: "vesper-rose",
    name: "Vesper Rose & Teal",
    summary: "Rose & mulberry warm pair; teal & indigo cool pair.",
    parts: {
      Soprano: buildTokens("#BE4668", "Rose Coral", 343),
      Alto: buildTokens("#883D7E", "Mulberry", 308),
      Tenor: buildTokens("#0F767B", "Deep Teal", 183),
      Bass: buildTokens("#494696", "Royal Indigo", 242),
    },
  },
  {
    id: "sanctuary-glass",
    name: "Stained Glass Gold & Garnet",
    summary: "Burnished amber-gold & garnet warm pair; teal & indigo cool pair.",
    parts: {
      Soprano: buildTokens("#B86B1A", "Glass Gold", 31),
      Alto: buildTokens("#A83E56", "Claret Rose", 346),
      Tenor: buildTokens("#0E7774", "Deep Teal", 178),
      Bass: buildTokens("#4C4799", "Sanctuary Indigo", 244),
    },
  },
  {
    id: "terracotta-vespers",
    name: "Coral & Plum-Sienna",
    summary: "Warm terracotta & plum-crimson; slate-teal & deep violet.",
    parts: {
      Soprano: buildTokens("#C4533D", "Warm Coral", 10),
      Alto: buildTokens("#9A4352", "Plum Sienna", 350),
      Tenor: buildTokens("#1B7280", "Slate Teal", 188),
      Bass: buildTokens("#57418E", "Deep Violet", 257),
    },
  },
  {
    id: "illuminated-manuscript",
    name: "Copper & Berry",
    summary: "Copper-ochre & deep berry warm pair; spruce & dusk cool pair.",
    parts: {
      Soprano: buildTokens("#C26528", "Burnished Copper", 24),
      Alto: buildTokens("#993A68", "Damson Berry", 331),
      Tenor: buildTokens("#16776D", "Spruce Teal", 174),
      Bass: buildTokens("#3E5299", "Dusk Blue", 227),
    },
  },
  {
    id: "evensong-plum",
    name: "Orchid & Burgundy",
    summary: "Orchid-rose & burgundy warm pair; cerulean & violet-indigo cool pair.",
    parts: {
      Soprano: buildTokens("#B3427C", "Orchid Rose", 329),
      Alto: buildTokens("#8D3E4F", "Burgundy", 347),
      Tenor: buildTokens("#0E7188", "Cerulean Teal", 191),
      Bass: buildTokens("#45428A", "Evensong Violet", 243),
    },
  },
];

const FALLBACK_SCHEME: PartPaletteScheme = PART_PALETTES[0] ?? {
  id: "vesper-rose",
  name: "Vesper Rose & Teal",
  summary: "Rose & mulberry warm pair; teal & indigo cool pair.",
  parts: {
    Soprano: buildTokens("#BE4668", "Rose Coral", 343),
    Alto: buildTokens("#883D7E", "Mulberry", 308),
    Tenor: buildTokens("#0F767B", "Deep Teal", 183),
    Bass: buildTokens("#494696", "Royal Indigo", 242),
  },
};

export const DEFAULT_PART_PALETTE: PartPaletteScheme = FALLBACK_SCHEME;

function findPaletteById(id: string | null | undefined): PartPaletteScheme {
  if (!id) return DEFAULT_PART_PALETTE;
  return PART_PALETTES.find((scheme) => scheme.id === id) ?? DEFAULT_PART_PALETTE;
}

function readStoredPaletteId(): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(PALETTE_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage contexts.
  }
  return null;
}

let activePalette: PartPaletteScheme = findPaletteById(readStoredPaletteId());
const listeners = new Set<(scheme: PartPaletteScheme) => void>();

export function getPartColors(
  part: PartName,
  scheme: PartPaletteScheme = activePalette,
): PartColorTokens {
  return scheme.parts[part];
}

export function applyPaletteToDocument(scheme: PartPaletteScheme = activePalette): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const style = document.documentElement.style;
  for (const part of ["Soprano", "Alto", "Tenor", "Bass"] as const) {
    const key = part.toLowerCase();
    const tokens = scheme.parts[part];
    style.setProperty(`--part-${key}`, tokens.main);
    style.setProperty(`--part-${key}-soft`, tokens.soft);
    style.setProperty(`--part-${key}-border`, tokens.border);
  }
}

export function getActivePalette(): PartPaletteScheme {
  return activePalette;
}

export function setActivePalette(id: string): PartPaletteScheme {
  const next = findPaletteById(id);
  activePalette = next;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(PALETTE_STORAGE_KEY, next.id);
    }
  } catch {
    // Ignore storage errors.
  }
  applyPaletteToDocument(next);
  for (const listener of listeners) {
    listener(next);
  }
  return next;
}

export function subscribePalette(listener: (scheme: PartPaletteScheme) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
