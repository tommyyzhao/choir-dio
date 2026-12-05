export type MedalTier = 0 | 1 | 2 | 3 | 4;

export interface MedalBadgeProps {
  tier: MedalTier;
  size?: "card" | "hero";
  accuracyPct?: number | null;
  accentColor?: string;
  showLabel?: boolean;
  showEmpty?: boolean;
  class?: string;
}

interface TierVisual {
  primary: string;
  rim: string;
  bg: string;
  shine: string;
  jewel: string;
}

const TIER_VISUALS: Record<MedalTier, TierVisual> = {
  0: {
    primary: "#828B97",
    rim: "rgba(130, 139, 151, 0.4)",
    bg: "rgba(130, 139, 151, 0.1)",
    shine: "rgba(255, 255, 255, 0.2)",
    jewel: "#828B97",
  },
  1: {
    primary: "#C2801E",
    rim: "#A66918",
    bg: "rgba(194, 128, 30, 0.16)",
    shine: "#F6D59B",
    jewel: "#D99B43",
  },
  2: {
    primary: "#7E8BA3",
    rim: "#98A7C2",
    bg: "rgba(126, 139, 163, 0.18)",
    shine: "#E6EEF9",
    jewel: "#B6C5DC",
  },
  3: {
    primary: "#D4A024",
    rim: "#B88416",
    bg: "rgba(212, 160, 36, 0.2)",
    shine: "#FFF1B8",
    jewel: "#F2C955",
  },
  4: {
    primary: "#E5B230",
    rim: "#BE4668",
    bg: "rgba(229, 178, 48, 0.22)",
    shine: "#FFF5C8",
    jewel: "#F06E93",
  },
};

const STAR_PATH =
  "M0 -5.6 L1.55 -1.85 L5.55 -1.5 L2.5 1.15 L3.42 5.1 L0 3 L-3.42 5.1 L-2.5 1.15 L-5.55 -1.5 L-1.55 -1.85 Z";

/** Plain-English label for a mastery medal tier. */
export function medalTierLabel(tier: MedalTier): string {
  switch (tier) {
    case 0:
      return "";
    case 1:
      return "Played";
    case 2:
      return "Silver";
    case 3:
      return "Gold";
    case 4:
      return "Mastered";
  }
}

/** Compute SVG stroke-dashoffset for a 0-100% accuracy ring. */
export function medalRingDashOffset(accuracyPct: number, circumference: number): number {
  const safeCircumference = Number.isFinite(circumference) && circumference > 0 ? circumference : 0;
  const clamped = Number.isFinite(accuracyPct) ? Math.min(100, Math.max(0, accuracyPct)) : 0;
  return safeCircumference * (1 - clamped / 100);
}

function renderTierGlyph(tier: MedalTier, visual: TierVisual) {
  if (tier === 0) {
    return (
      <path
        d={STAR_PATH}
        transform="translate(12 12) scale(0.9)"
        fill="none"
        stroke={visual.primary}
        stroke-width="1.3"
        stroke-dasharray="2 1.6"
        opacity="0.65"
      />
    );
  }

  if (tier === 1) {
    return (
      <path
        d={STAR_PATH}
        transform="translate(12 12.2) scale(1.05)"
        fill={visual.primary}
        stroke={visual.shine}
        stroke-width="0.65"
        stroke-linejoin="round"
      />
    );
  }

  if (tier === 2) {
    return (
      <>
        <path
          d={STAR_PATH}
          transform="translate(8.5 12.3) scale(0.74)"
          fill={visual.shine}
          stroke={visual.primary}
          stroke-width="0.9"
          stroke-linejoin="round"
        />
        <path
          d={STAR_PATH}
          transform="translate(15.5 12.3) scale(0.74)"
          fill={visual.shine}
          stroke={visual.primary}
          stroke-width="0.9"
          stroke-linejoin="round"
        />
      </>
    );
  }

  if (tier === 3) {
    return (
      <>
        <path
          d={STAR_PATH}
          transform="translate(12 8.7) scale(0.72)"
          fill={visual.jewel}
          stroke={visual.rim}
          stroke-width="0.75"
          stroke-linejoin="round"
        />
        <path
          d={STAR_PATH}
          transform="translate(7.9 14.5) scale(0.62)"
          fill={visual.jewel}
          stroke={visual.rim}
          stroke-width="0.75"
          stroke-linejoin="round"
        />
        <path
          d={STAR_PATH}
          transform="translate(16.1 14.5) scale(0.62)"
          fill={visual.jewel}
          stroke={visual.rim}
          stroke-width="0.75"
          stroke-linejoin="round"
        />
      </>
    );
  }

  // Tier 4: Crown ("Mastered")
  return (
    <>
      <path
        d="M5.6 15.8 L4.8 9.2 L8.8 11.8 L12 6.8 L15.2 11.8 L19.2 9.2 L18.4 15.8 Z"
        fill={visual.primary}
        stroke={visual.shine}
        stroke-width="0.7"
        stroke-linejoin="round"
      />
      <rect x="6.2" y="16.2" width="11.6" height="1.8" rx="0.9" fill={visual.rim} />
      <circle cx="12" cy="12.9" r="1.25" fill={visual.jewel} />
      <circle cx="8.4" cy="13.8" r="0.8" fill={visual.shine} />
      <circle cx="15.6" cy="13.8" r="0.8" fill={visual.shine} />
    </>
  );
}

export function MedalBadge(props: MedalBadgeProps) {
  const { tier, size = "card", accuracyPct, accentColor, showEmpty = false } = props;
  const label = medalTierLabel(tier);
  const visual = TIER_VISUALS[tier];

  if (size === "card") {
    if (tier === 0 && !showEmpty) return null;
    const showLabel = props.showLabel ?? false;
    return (
      <span
        class={`medal-badge medal-badge-card medal-tier-${tier} ${props.class ?? ""}`.trim()}
        title={label || "Unplayed"}
        data-testid="medal-badge"
        data-tier={tier}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          role={showLabel ? undefined : "img"}
          aria-hidden={showLabel ? "true" : undefined}
          aria-label={showLabel ? undefined : label || "Unplayed"}
          class="medal-badge-svg"
        >
          <circle
            cx="12"
            cy="12"
            r="10.2"
            fill={visual.bg}
            stroke={visual.rim}
            stroke-width={tier === 4 ? "1.5" : "1.2"}
          />
          {tier >= 3 && (
            <circle
              cx="12"
              cy="12"
              r="8.4"
              stroke={visual.shine}
              stroke-width="0.65"
              opacity="0.65"
            />
          )}
          {renderTierGlyph(tier, visual)}
        </svg>
        {showLabel && label && <span class="medal-badge-label">{label}</span>}
      </span>
    );
  }

  // Ceremonial hero medal (72px) with animated SVG accuracy progress ring
  const ringRadius = 32;
  const circumference = 2 * Math.PI * ringRadius;
  const pct = accuracyPct ?? (tier > 0 ? 100 : 0);
  const dashOffset = medalRingDashOffset(pct, circumference);
  const ringStroke = accentColor ?? (tier === 4 ? visual.rim : visual.primary);
  const showLabel = props.showLabel ?? Boolean(label);
  const ariaLabel = label
    ? accuracyPct !== null && accuracyPct !== undefined
      ? `${label} medal, ${Math.round(pct)}% accuracy`
      : `${label} medal`
    : "Unplayed medal";

  return (
    <div
      class={`medal-badge medal-badge-hero medal-tier-${tier} ${props.class ?? ""}`.trim()}
      role="img"
      aria-label={ariaLabel}
      data-testid="medal-badge-hero"
      data-tier={tier}
    >
      <svg
        width="72"
        height="72"
        viewBox="0 0 76 76"
        fill="none"
        aria-hidden="true"
        class="medal-hero-svg"
      >
        {/* Outer leaded track */}
        <circle
          cx="38"
          cy="38"
          r={ringRadius}
          stroke="var(--border-strong, rgba(142, 118, 108, 0.35))"
          stroke-width="4.5"
          opacity="0.45"
        />
        {/* Animated accuracy progress ring */}
        <circle
          cx="38"
          cy="38"
          r={ringRadius}
          stroke={ringStroke}
          stroke-width="4.5"
          stroke-linecap="round"
          stroke-dasharray={circumference.toFixed(2)}
          stroke-dashoffset={dashOffset.toFixed(2)}
          transform="rotate(-90 38 38)"
          class="medal-hero-ring"
        />
        {/* Inner stained-glass medallion disc */}
        <circle
          cx="38"
          cy="38"
          r="25.5"
          fill={visual.bg}
          stroke={visual.rim}
          stroke-width={tier === 4 ? "1.8" : "1.3"}
        />
        {/* Sunlit glass top sheen */}
        <path
          d="M19 30 A21 21 0 0 1 57 30 A25 18 0 0 0 19 30 Z"
          fill={visual.shine}
          opacity={tier >= 3 ? "0.35" : "0.22"}
        />
        {/* Stamped stars / crown emblem scaled into center */}
        <g transform="translate(14 14) scale(2)">{renderTierGlyph(tier, visual)}</g>
      </svg>
      {showLabel && label && (
        <span class="medal-hero-label" data-testid="medal-tier-label">
          {label}
        </span>
      )}
    </div>
  );
}
