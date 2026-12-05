import { type HomePulse, PART_NAMES, type PartName, partShortLabel } from "../../shared/baml.js";
import { getPartColors, type PartPaletteScheme } from "../theme/palettes.js";

export const DEFAULT_ROSE_TARGET_PER_PART = 4;

export interface RoseWindowPartState {
  part: PartName;
  count: number;
  fillRatio: number;
  active: boolean;
}

export interface RoseWindowState {
  parts: readonly RoseWindowPartState[];
  byPart: Record<PartName, RoseWindowPartState>;
  allFourActive: boolean;
  quietParts: readonly PartName[];
  activeCount: number;
  totalRuns: number;
  targetPerPart: number;
  statusLine: string;
}

export interface RoseWindowProps {
  pulse: HomePulse;
  palette?: PartPaletteScheme;
  highlightPart?: PartName | null;
  targetPerPart?: number;
  size?: number;
  showLegend?: boolean;
  showStatus?: boolean;
  class?: string;
}

/** Format a warm, plain-English co-op invite line with zero ranking or comparison. */
export function formatRoseStatusLine(
  allFourActive: boolean,
  quietParts: readonly PartName[],
): string {
  if (allFourActive) {
    return "All 4 parts rehearsing!";
  }
  if (quietParts.length >= PART_NAMES.length) {
    return "Sing a run to light your section";
  }
  if (quietParts.length === 1) {
    return `Waiting on ${quietParts[0]}`;
  }
  if (quietParts.length === 2) {
    return `Waiting on ${quietParts[0]} & ${quietParts[1]}`;
  }
  const head = quietParts.slice(0, -1).join(", ");
  const tail = quietParts[quietParts.length - 1];
  return `Waiting on ${head} & ${tail}`;
}

/**
 * Pure helper computing the 4-piece stained-glass rose window illumination state.
 * Uses a square-root fill curve (`Math.min(1, Math.sqrt(count / targetPerPart))`) so
 * the first singer lights their section warmly and 4+ runs bring full radiance.
 */
export function computeRoseWindowState(
  pulse: HomePulse,
  targetPerPart = DEFAULT_ROSE_TARGET_PER_PART,
): RoseWindowState {
  const safeTarget =
    Number.isFinite(targetPerPart) && targetPerPart > 0
      ? targetPerPart
      : DEFAULT_ROSE_TARGET_PER_PART;

  const counts = new Map<PartName, number>();
  for (const item of pulse.by_part) {
    const clean = Number.isFinite(item.count) ? Math.max(0, item.count) : 0;
    counts.set(item.part, (counts.get(item.part) ?? 0) + clean);
  }

  const parts: RoseWindowPartState[] = PART_NAMES.map((part) => {
    const count = counts.get(part) ?? 0;
    const fillRatio = count <= 0 ? 0 : Math.min(1, Math.sqrt(count / safeTarget));
    return {
      part,
      count,
      fillRatio,
      active: count > 0,
    };
  });

  const byPart = Object.fromEntries(parts.map((entry) => [entry.part, entry])) as Record<
    PartName,
    RoseWindowPartState
  >;
  const quietParts = parts.filter((entry) => !entry.active).map((entry) => entry.part);
  const allFourActive = quietParts.length === 0;
  const activeCount = parts.length - quietParts.length;
  const sumCounts = parts.reduce((sum, entry) => sum + entry.count, 0);
  const rawTotal = Number.isFinite(pulse.total_parts_rehearsed)
    ? Math.max(0, pulse.total_parts_rehearsed)
    : 0;
  const totalRuns = Math.max(sumCounts, rawTotal);

  return {
    parts,
    byPart,
    allFourActive,
    quietParts,
    activeCount,
    totalRuns,
    targetPerPart: safeTarget,
    statusLine: formatRoseStatusLine(allFourActive, quietParts),
  };
}

const CX = 80;
const CY = 80;
const INNER_R = 19;
const OUTER_R = 64;
const INV_SQRT2 = Math.SQRT1_2;

/** Builds a 90-degree top sector centered at 12 o'clock (-135deg to -45deg). */
function topSectorPath(rInner: number, rOuter: number): string {
  const d0 = rInner * INV_SQRT2;
  const d1 = rOuter * INV_SQRT2;
  const x0L = (CX - d0).toFixed(2);
  const y0L = (CY - d0).toFixed(2);
  const x1L = (CX - d1).toFixed(2);
  const y1L = (CY - d1).toFixed(2);
  const x1R = (CX + d1).toFixed(2);
  const y1R = (CY - d1).toFixed(2);
  const x0R = (CX + d0).toFixed(2);
  const y0R = (CY - d0).toFixed(2);
  return `M ${x0L} ${y0L} L ${x1L} ${y1L} A ${rOuter.toFixed(2)} ${rOuter.toFixed(2)} 0 0 1 ${x1R} ${y1R} L ${x0R} ${y0R} A ${rInner.toFixed(2)} ${rInner.toFixed(2)} 0 0 0 ${x0L} ${y0L} Z`;
}

const FULL_PETAL_PATH = topSectorPath(INNER_R, OUTER_R);

interface PetalLayout {
  part: PartName;
  rotateDeg: number;
  labelX: number;
  labelY: number;
}

// Soprano at crown (12 o'clock), Alto left (9), Tenor right (3), Bass foundation (6)
const PETAL_LAYOUTS: readonly PetalLayout[] = [
  { part: "Soprano", rotateDeg: 0, labelX: 80, labelY: 39 },
  { part: "Alto", rotateDeg: 270, labelX: 39, labelY: 80 },
  { part: "Tenor", rotateDeg: 90, labelX: 121, labelY: 80 },
  { part: "Bass", rotateDeg: 180, labelX: 80, labelY: 121 },
];

export function RoseWindow(props: RoseWindowProps) {
  const {
    pulse,
    palette,
    highlightPart,
    targetPerPart,
    size = 148,
    showLegend = true,
    showStatus = false,
  } = props;
  const state = computeRoseWindowState(pulse, targetPerPart);

  return (
    <div
      class={`rose-window ${state.allFourActive ? "rose-window-complete" : ""} ${props.class ?? ""}`.trim()}
      data-testid="rose-window"
      data-all-four-active={state.allFourActive ? "true" : "false"}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 160 160"
        fill="none"
        role="img"
        aria-label={`Choir rose window: ${state.statusLine}`}
        class="rose-window-svg"
      >
        {/* Outer stone/leaded bezel */}
        <circle
          cx={CX}
          cy={CY}
          r="70"
          fill="var(--bg-linen, rgba(142, 118, 108, 0.08))"
          stroke="var(--border-strong, rgba(142, 118, 108, 0.42))"
          stroke-width="2"
        />
        <circle
          cx={CX}
          cy={CY}
          r="65.5"
          stroke="var(--brass, #8e6e33)"
          stroke-width="0.9"
          opacity={state.allFourActive ? "0.75" : "0.35"}
        />

        {/* Four stained-glass voice petals */}
        {PETAL_LAYOUTS.map(({ part, rotateDeg, labelX, labelY }) => {
          const entry = state.byPart[part];
          const tokens = getPartColors(part, palette);
          const isHighlighted = highlightPart === part;
          const litOuterR = INNER_R + (OUTER_R - INNER_R) * entry.fillRatio;
          const litPath = entry.fillRatio > 0 ? topSectorPath(INNER_R, litOuterR) : null;

          return (
            <g
              key={part}
              class={`rose-window-petal ${entry.active ? "rose-window-petal-active" : "rose-window-petal-quiet"} ${isHighlighted ? "rose-window-petal-highlight" : ""}`.trim()}
              data-testid={`rose-petal-${part.toLowerCase()}`}
              data-fill-ratio={entry.fillRatio.toFixed(3)}
            >
              <g transform={`rotate(${rotateDeg} ${CX} ${CY})`}>
                {/* Frosted unlit glass base */}
                <path
                  d={FULL_PETAL_PATH}
                  fill={entry.active ? tokens.soft : "var(--bg-card, rgba(255, 253, 249, 0.45))"}
                  stroke="var(--border-strong, rgba(142, 118, 108, 0.45))"
                  stroke-width="1.5"
                />

                {/* Illuminated stained-glass fill expanding with sqrt fillRatio */}
                {litPath && (
                  <path
                    d={litPath}
                    fill={tokens.main}
                    fill-opacity={(0.36 + 0.56 * entry.fillRatio).toFixed(2)}
                  />
                )}

                {/* Delicate cathedral lancet arch tracery */}
                <path
                  d="M 55 55 Q 80 18 105 55"
                  stroke={entry.active ? "#FFFFFF" : tokens.border}
                  stroke-width="1"
                  opacity={entry.active ? "0.42" : "0.38"}
                  fill="none"
                />

                {/* Highlight glow outline for the singer's own section */}
                {isHighlighted && (
                  <path
                    d={FULL_PETAL_PATH}
                    fill="none"
                    stroke={tokens.main}
                    stroke-width="2.4"
                    class="rose-window-petal-ring"
                  />
                )}
              </g>

              {/* Upright S/A/T/B glass initial */}
              <text
                x={labelX}
                y={labelY + 4}
                text-anchor="middle"
                font-size="12"
                font-weight="700"
                fill={entry.fillRatio >= 0.65 ? "#FFFFFF" : tokens.main}
                opacity={entry.active ? "0.96" : "0.62"}
              >
                {partShortLabel(part)}
              </text>
            </g>
          );
        })}

        {/* Center rosette: glows warmly in gold when all 4 parts are active */}
        <g
          class={`rose-window-rosette ${state.allFourActive ? "rose-window-rosette-active" : ""}`.trim()}
          data-testid="rose-window-rosette"
        >
          {state.allFourActive && <circle cx={CX} cy={CY} r="22" fill="#F2C955" opacity="0.28" />}
          <circle
            cx={CX}
            cy={CY}
            r={INNER_R}
            fill={state.allFourActive ? "#E0B96B" : "var(--bg-card-solid, #fffdf9)"}
            stroke={
              state.allFourActive ? "#FFF2BE" : "var(--border-strong, rgba(142, 118, 108, 0.48))"
            }
            stroke-width="1.8"
          />
          {state.allFourActive ? (
            <>
              <path
                d="M80 67 L83.2 76.8 L93 80 L83.2 83.2 L80 93 L76.8 83.2 L67 80 L76.8 76.8 Z"
                fill="#FFF7D6"
              />
              <circle cx={CX} cy={CY} r="3.4" fill="#B88416" />
            </>
          ) : (
            <text
              x={CX}
              y={CY + 4}
              text-anchor="middle"
              font-size="11"
              font-weight="700"
              fill="var(--ink-muted, #5b6075)"
            >
              {state.activeCount}/4
            </text>
          )}
        </g>
      </svg>

      {showStatus && (
        <div
          class={`rose-window-status ${state.allFourActive ? "rose-window-status-complete" : ""}`.trim()}
          data-testid="rose-window-status"
        >
          {state.statusLine}
        </div>
      )}

      {showLegend && (
        <div class="rose-window-legend" data-testid="rose-window-legend">
          {state.parts.map(({ part, count, active }) => {
            const tokens = getPartColors(part, palette);
            const isMine = highlightPart === part;
            return (
              <div
                key={part}
                class={`rose-window-legend-item ${active ? "rose-window-legend-active" : ""} ${isMine ? "rose-window-legend-mine" : ""}`.trim()}
                title={`${part}: ${count} ${count === 1 ? "run" : "runs"}`}
                data-testid={`rose-legend-${part.toLowerCase()}`}
              >
                <span
                  class="rose-window-legend-dot"
                  style={{
                    background: tokens.main,
                    opacity: active ? 1 : 0.35,
                  }}
                  aria-hidden="true"
                />
                <span class="rose-window-legend-short">{partShortLabel(part)}</span>
                <span class="rose-window-legend-count">{count}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
