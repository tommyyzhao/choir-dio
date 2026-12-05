import type { PartName } from "../../shared/baml.js";

export interface PartColorTokens {
  main: string;
  soft: string;
  border: string;
  glow: string;
  ribbonFill: string;
  ribbonActiveFill: string;
  ribbonStroke: string;
  ribbonCenter: string;
  otherFill: string;
  label: string;
  hueDeg: number;
  rgb: readonly [number, number, number];
}

export interface PartPaletteScheme {
  id: string;
  name: string;
  summary: string;
  parts: Record<PartName, PartColorTokens>;
}

const PALETTE_STORAGE_KEY = "choir_dio_palette_id";

function hexToRgbTuple(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

function rgba(hex: string, alpha: number): string {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const num = Number.parseInt(clean, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function buildTokens(main: string, label: string, hueDeg: number, isDark = false): PartColorTokens {
  return {
    main,
    soft: rgba(main, isDark ? 0.2 : 0.12),
    border: rgba(main, isDark ? 0.56 : 0.42),
    glow: rgba(main, isDark ? 0.44 : 0.3),
    ribbonFill: rgba(main, isDark ? 0.22 : 0.18),
    ribbonActiveFill: rgba(main, isDark ? 0.38 : 0.32),
    ribbonStroke: rgba(main, isDark ? 0.92 : 0.85),
    ribbonCenter: main,
    otherFill: main,
    label,
    hueDeg,
    rgb: hexToRgbTuple(main),
  };
}

export const VESPER_ROSE_LIGHT: PartPaletteScheme = {
  id: "vesper-rose",
  name: "Vesper Rose & Teal",
  summary: "Locked canonical palette: rose & mulberry warm pair; teal & indigo cool pair.",
  parts: {
    Soprano: buildTokens("#BE4668", "Rose Coral", 343, false),
    Alto: buildTokens("#883D7E", "Mulberry", 308, false),
    Tenor: buildTokens("#0F767B", "Deep Teal", 183, false),
    Bass: buildTokens("#494696", "Royal Indigo", 242, false),
  },
};

export const VESPER_ROSE_DARK: PartPaletteScheme = {
  id: "vesper-rose-dark",
  name: "Vesper Rose & Teal (Dusk)",
  summary: "Luminous Vesper Rose & Teal tuned for dark velvet acoustics.",
  parts: {
    Soprano: buildTokens("#F06E93", "Rose Coral", 343, true),
    Alto: buildTokens("#CC78C2", "Mulberry", 308, true),
    Tenor: buildTokens("#3AD0D6", "Deep Teal", 183, true),
    Bass: buildTokens("#8F8CF0", "Royal Indigo", 242, true),
  },
};

export const PART_PALETTES: readonly PartPaletteScheme[] = [VESPER_ROSE_LIGHT, VESPER_ROSE_DARK];

export const DEFAULT_PART_PALETTE: PartPaletteScheme = VESPER_ROSE_LIGHT;

export function getVesperPalette(tone: "light" | "dark"): PartPaletteScheme {
  return tone === "dark" ? VESPER_ROSE_DARK : VESPER_ROSE_LIGHT;
}

function findPaletteById(id: string | null | undefined): PartPaletteScheme {
  if (id === "vesper-rose-dark") return VESPER_ROSE_DARK;
  return DEFAULT_PART_PALETTE;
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
    style.setProperty(`--part-${key}-glow`, tokens.glow);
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
