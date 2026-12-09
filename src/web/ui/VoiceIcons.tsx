import type { ComponentChildren } from "preact";
import type { PartName } from "../../shared/baml.js";
import type { IconFamily } from "../theme/styles.js";

export type VoiceIconMood =
  | "idle"
  | "active"
  | "singing"
  | "in-pocket"
  | "sharp"
  | "flat"
  | "radiant";

export interface VoiceIconProps {
  family?: IconFamily;
  part: PartName;
  size?: number;
  mood?: VoiceIconMood;
  class?: string;
}

function renderCritter(part: PartName): ComponentChildren {
  switch (part) {
    case "Soprano":
      // Expressive Singing Lark: bold crown crest, open singing beak, swept tail & arched wing
      return (
        <>
          {/* Tail feathers fanning left */}
          <path d="M2.2 18.2L9.2 19.6L3.4 23.4L8.6 22.4Z" fill="currentColor" opacity="0.88" />
          {/* Crown feather crest */}
          <path
            d="M12.2 9.4C12.8 4.6 16.4 2.4 19.6 4.4C17.6 5.6 17.5 7.4 18.6 8.6Z"
            fill="currentColor"
          />
          {/* Plump songbird head + body */}
          <path
            d="M7.6 20.6C6.4 15.8 9.2 10.6 14.4 9.2C18.6 8.1 22.8 10.6 23.6 14.8C24.5 19.6 21.8 25.4 16.4 26.8C11.8 28 8.6 24.8 7.6 20.6Z"
            fill="currentColor"
          />
          {/* Open joyful singing beak */}
          <path d="M22.8 12.2L29.2 10.2L23.5 14.2Z" fill="currentColor" />
          <path d="M23.3 14.4L28.2 15.6L22.6 16.4Z" fill="currentColor" opacity="0.85" />
          {/* Sculpted arched wing highlight */}
          <path
            d="M10.8 19.2C11.8 15.6 16.4 15.2 18.8 18.2C17.4 22.4 12.4 22.8 10.8 19.2Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.46"
          />
          {/* Bright eye + catchlight + warm rosy cheek */}
          <circle cx="19.2" cy="13.2" r="1.75" fill="var(--critter-eye, #1E2233)" />
          <circle cx="19.8" cy="12.6" r="0.62" fill="var(--critter-shine, #FFFFFF)" />
          <ellipse cx="17.8" cy="15.8" rx="1.7" ry="1.05" fill="#FDA4AF" opacity="0.78" />
          {/* Tiny floating eighth-note spark */}
          <path
            d="M27.4 7.6V3.6L30.2 2.9"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            fill="none"
          />
          <circle cx="26.3" cy="8.1" r="1.35" fill="currentColor" />
        </>
      );

    case "Alto":
      // Serene Peace Dove: lifted feathered wing, fanned wedge tail, curved breast & olive sprig
      return (
        <>
          {/* Raised graceful back wing with scalloped feather contour */}
          <path
            d="M13.6 14.4C10.2 9.4 6.2 6.4 4.2 7.8C3.2 8.6 4.4 11.4 6.6 13.4C4.8 13.8 5.2 15.8 7.8 16.8Z"
            fill="currentColor"
            opacity="0.86"
          />
          {/* Classic fanned wedge tail */}
          <path d="M2.6 22.2L9.8 19.2L9.2 24.4L3.8 25.4Z" fill="currentColor" opacity="0.82" />
          {/* Sculpted swan-curved dove body & proud chest */}
          <path
            d="M8.6 21.8C8.4 17.6 11.4 13.4 15.4 11.2C17.2 8.2 20.6 7.4 23.2 9.4C25.2 11 25.4 14.2 23.8 16.8C23.8 21.8 19.8 26.6 14 26.8C10.8 26.9 8.7 24.6 8.6 21.8Z"
            fill="currentColor"
          />
          {/* Soft folded inner wing highlight */}
          <path
            d="M11.6 19.6C13 15.8 17.8 15.4 19.6 19C17.8 22.8 13 23 11.6 19.6Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.48"
          />
          {/* Dainty beak */}
          <path d="M24.2 11.6L27.8 12.6L24.1 13.9Z" fill="currentColor" />
          {/* Iconic tiny olive leaf sprig held in beak */}
          <path
            d="M26.8 13.1C28.4 14.4 29.4 16.2 29.8 17.8"
            stroke="currentColor"
            stroke-width="1.2"
            stroke-linecap="round"
            fill="none"
            opacity="0.85"
          />
          <ellipse
            cx="28.6"
            cy="15.2"
            rx="1.8"
            ry="1"
            transform="rotate(-28 28.6 15.2)"
            fill="currentColor"
            opacity="0.82"
          />
          {/* Serene smiling closed eye + cheek */}
          <path
            d="M19.8 11.6C20.5 10.6 22 10.6 22.7 11.6"
            stroke="var(--critter-eye, #1E2233)"
            stroke-width="1.65"
            stroke-linecap="round"
            fill="none"
          />
          <ellipse cx="21.4" cy="14" rx="1.6" ry="1" fill="#FDA4AF" opacity="0.74" />
        </>
      );

    case "Tenor":
      // Unmistakable Clever Fox: tall pointed ears, flared cheek tufts, crisp muzzle mask & nose tip
      return (
        <>
          {/* Tall iconic pointed triangular fox ears */}
          <path d="M5.6 14.2L4.2 3.2L13.2 8.8Z" fill="currentColor" stroke-linejoin="round" />
          <path d="M26.4 14.2L27.8 3.2L18.8 8.8Z" fill="currentColor" stroke-linejoin="round" />
          {/* Bright inner ear triangles */}
          <path
            d="M7.1 12.2L6.2 6.2L11.2 9.4Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.52"
          />
          <path
            d="M24.9 12.2L25.8 6.2L20.8 9.4Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.52"
          />
          {/* Wide diamond fox head with unmistakable pointed cheek ruffs & tapering snout */}
          <path
            d="M16 8.2C20.4 8.2 24.4 10.4 26.2 14L29 17.6L25.6 20.4C23.8 24.2 19.6 27.6 16 28.2C12.4 27.6 8.2 24.2 6.4 20.4L3 17.6L5.8 14C7.6 10.4 11.6 8.2 16 8.2Z"
            fill="currentColor"
          />
          {/* Signature white fox cheek-ruff & snout mask */}
          <path
            d="M4.6 17.8C7.6 16.4 11.4 17.6 16 21.2C20.6 17.6 24.4 16.4 27.4 17.8L25.2 20.6C23.4 24.1 19.5 27.3 16 27.9C12.5 27.3 8.6 24.1 6.8 20.6Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.62"
          />
          {/* Expressive alert eyes + catchlights */}
          <circle cx="11.6" cy="15.8" r="1.65" fill="var(--critter-eye, #1E2233)" />
          <circle cx="20.4" cy="15.8" r="1.65" fill="var(--critter-eye, #1E2233)" />
          <circle cx="12.1" cy="15.2" r="0.55" fill="var(--critter-shine, #FFFFFF)" />
          <circle cx="20.9" cy="15.2" r="0.55" fill="var(--critter-shine, #FFFFFF)" />
          {/* Prominent pointed nose right at tip */}
          <ellipse cx="16" cy="23.2" rx="2.35" ry="1.7" fill="var(--critter-eye, #1E2233)" />
          <ellipse cx="9.2" cy="18.6" rx="1.6" ry="0.95" fill="#FDA4AF" opacity="0.68" />
          <ellipse cx="22.8" cy="18.6" rx="1.6" ry="0.95" fill="#FDA4AF" opacity="0.68" />
        </>
      );

    case "Bass":
      // Cozy Warm Bear: big round ears, oversized snout, wide nose, warm smile & choir bow tie
      return (
        <>
          {/* Big iconic round bear ears */}
          <circle cx="7.4" cy="8.2" r="4.5" fill="currentColor" />
          <circle cx="24.6" cy="8.2" r="4.5" fill="currentColor" />
          <circle cx="7.4" cy="8.2" r="2.2" fill="var(--critter-shine, #FFFFFF)" opacity="0.48" />
          <circle cx="24.6" cy="8.2" r="2.2" fill="var(--critter-shine, #FFFFFF)" opacity="0.48" />
          {/* Broad cozy rounded bear head */}
          <ellipse cx="16" cy="16.4" rx="11.4" ry="10.2" fill="currentColor" />
          {/* Oversized lighter bear muzzle */}
          <ellipse
            cx="16"
            cy="19.6"
            rx="5.6"
            ry="4.3"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.6"
          />
          {/* Friendly round bear eyes + catchlights */}
          <circle cx="11.2" cy="14" r="1.65" fill="var(--critter-eye, #1E2233)" />
          <circle cx="20.8" cy="14" r="1.65" fill="var(--critter-eye, #1E2233)" />
          <circle cx="11.7" cy="13.4" r="0.55" fill="var(--critter-shine, #FFFFFF)" />
          <circle cx="21.3" cy="13.4" r="0.55" fill="var(--critter-shine, #FFFFFF)" />
          {/* Bold wide bear nose + gentle smile */}
          <ellipse cx="16" cy="18.2" rx="2.55" ry="1.7" fill="var(--critter-eye, #1E2233)" />
          <path
            d="M16 19.7V21.1M13.6 21.1C14.5 22.3 17.5 22.3 18.4 21.1"
            stroke="var(--critter-eye, #1E2233)"
            stroke-width="1.35"
            stroke-linecap="round"
            fill="none"
          />
          {/* Neat choir bow tie */}
          <path
            d="M11.6 26.8L16 25.3L20.4 26.8L19.8 29.4L16 27.9L12.2 29.4Z"
            fill="currentColor"
            opacity="0.92"
          />
          <circle cx="16" cy="27.2" r="1.15" fill="var(--critter-shine, #FFFFFF)" opacity="0.72" />
        </>
      );
  }
}

function renderRadiantHalo(part: PartName): ComponentChildren {
  const isBird = part === "Soprano" || part === "Alto";
  return (
    <g class="voice-icon-radiant-aura">
      <circle cx="16" cy="16" r="14.4" fill="#F2C14E" opacity="0.2" />
      <path
        d={
          isBird
            ? "M4.8 2.4L5.5 4.2L7.3 4.9L5.5 5.6L4.8 7.4L4.1 5.6L2.3 4.9L4.1 4.2Z"
            : "M16 1L16.7 2.8L18.5 3.5L16.7 4.2L16 6L15.3 4.2L13.5 3.5L15.3 2.8Z"
        }
        fill="#F2C14E"
        opacity="0.95"
      />
      <path
        d="M27.6 24.4L28.1 25.8L29.5 26.3L28.1 26.8L27.6 28.2L27.1 26.8L25.7 26.3L27.1 25.8Z"
        fill="#F2C14E"
        opacity="0.9"
      />
    </g>
  );
}

export function VoiceIcon(props: VoiceIconProps) {
  const size = props.size ?? 26;
  const mood = props.mood ?? "idle";
  const moodClass = mood !== "idle" ? `voice-icon-${mood}` : "";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      class={`voice-icon ${moodClass} ${props.class ?? ""}`.trim()}
    >
      {mood === "radiant" && renderRadiantHalo(props.part)}
      {renderCritter(props.part)}
    </svg>
  );
}

interface UiIconProps {
  size?: number;
  class?: string;
}

export function IconSun(props: UiIconProps) {
  const s = props.size ?? 18;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <circle cx="10" cy="10" r="3.6" fill="currentColor" />
      <path
        d="M10 2.6V4.3M10 15.7V17.4M2.6 10H4.3M15.7 10H17.4M4.8 4.8L6 6M14 14L15.2 15.2M15.2 4.8L14 6M6 14L4.8 15.2"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
      />
    </svg>
  );
}

export function IconMoon(props: UiIconProps) {
  const s = props.size ?? 18;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <path d="M13.6 3.5C9.5 3.9 6.3 7.3 6.3 11.4C6.3 15.6 9.9 18 14.2 16.9C11.4 15.8 10.1 12.8 10.7 9.8C11.2 7.1 12.7 5 13.6 3.5Z" />
      <path
        d="M15.3 5.5L15.9 7L17.4 7.6L15.9 8.2L15.3 9.7L14.7 8.2L13.2 7.6L14.7 7Z"
        opacity="0.85"
      />
    </svg>
  );
}

export function IconBack(props: UiIconProps) {
  const s = props.size ?? 18;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M12.5 4.5L7 10L12.5 15.5"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

export function IconChevronDown(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M5.5 7.75L10 12.25L14.5 7.75"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

export function IconSearch(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <circle cx="9" cy="9" r="5.2" stroke="currentColor" stroke-width="1.8" />
      <path
        d="M13.1 13.1L16.6 16.6"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
      />
    </svg>
  );
}

export function IconSettings(props: UiIconProps) {
  const s = props.size ?? 18;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path d="M4 6H16M4 14H16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
      <circle cx="7.5" cy="6" r="2.2" fill="currentColor" />
      <circle cx="12.5" cy="14" r="2.2" fill="currentColor" />
    </svg>
  );
}

export function IconPlay(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <path d="M6.4 4.3C5.7 3.9 5 4.4 5 5.2V14.8C5 15.6 5.7 16.1 6.4 15.7L15.2 10.9C15.9 10.5 15.9 9.5 15.2 9.1Z" />
    </svg>
  );
}

export function IconPause(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <rect x="5.5" y="4.2" width="3.4" height="11.6" rx="1.5" />
      <rect x="11.1" y="4.2" width="3.4" height="11.6" rx="1.5" />
    </svg>
  );
}

export function IconRestart(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <rect x="4.5" y="4.8" width="2.2" height="10.4" rx="1.1" />
      <path d="M14.4 5C15 4.7 15.6 5.1 15.6 5.8V14.2C15.6 14.9 15 15.3 14.4 15L7.8 10.8C7.2 10.4 7.2 9.6 7.8 9.2Z" />
    </svg>
  );
}

/** Unmistakable tuning fork icon representing "Hear starting pitch" reference tone. */
export function IconTuningFork(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M7.2 3.2V8.8C7.2 10.5 8.4 11.7 10 11.7C11.6 11.7 12.8 10.5 12.8 8.8V3.2M10 11.7V16.8"
        stroke="currentColor"
        stroke-width="1.85"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx="10" cy="17.1" r="1.2" fill="currentColor" />
      <path
        d="M4.2 5.4C3.5 6.3 3.5 7.7 4.2 8.6M15.8 5.4C16.5 6.3 16.5 7.7 15.8 8.6"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linecap="round"
        opacity="0.7"
      />
    </svg>
  );
}

export function IconLoop(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M5.5 8.5C5.5 6.3 7.3 4.8 9.5 4.8H14.5M14.5 4.8L12.3 2.8M14.5 4.8L12.3 6.8"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <path
        d="M14.5 11.5C14.5 13.7 12.7 15.2 10.5 15.2H5.5M5.5 15.2L7.7 13.2M5.5 15.2L7.7 17.2"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

export function IconMic(props: UiIconProps) {
  const s = props.size ?? 16;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <rect
        x="7.4"
        y="3.2"
        width="5.2"
        height="8.4"
        rx="2.6"
        stroke="currentColor"
        stroke-width="1.75"
      />
      <path
        d="M5 9.8C5 12.6 7.2 14.6 10 14.6C12.8 14.6 15 12.6 15 9.8M10 14.6V17.2M7.6 17.2H12.4"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
    </svg>
  );
}

export function IconSplitView(props: UiIconProps) {
  const s = props.size ?? 15;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <rect
        x="3"
        y="3.5"
        width="14"
        height="13"
        rx="2.4"
        stroke="currentColor"
        stroke-width="1.7"
      />
      <path d="M10 3.8V16.2" stroke="currentColor" stroke-width="1.6" />
    </svg>
  );
}

export function IconSheetMusic(props: UiIconProps) {
  const s = props.size ?? 15;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M3.2 5.5H16.8M3.2 9.5H16.8M3.2 13.5H11"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        opacity="0.72"
      />
      <circle cx="13.8" cy="14.2" r="2.1" fill="currentColor" />
      <path d="M15.5 14V6.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
    </svg>
  );
}

export function IconPitchWave(props: UiIconProps) {
  const s = props.size ?? 15;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M3 13.2C5.2 13.2 5.8 6.8 8.4 6.8C11 6.8 11.4 12.8 14 12.8C15.8 12.8 16.4 9.5 17.5 8.8"
        stroke="currentColor"
        stroke-width="1.9"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx="8.4" cy="6.8" r="1.5" fill="currentColor" />
    </svg>
  );
}

export function IconMetronome(props: UiIconProps) {
  const s = props.size ?? 14;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      class={props.class}
    >
      <path
        d="M6.4 16.5L8.6 4.2C8.8 3.5 9.3 3.2 10 3.2C10.7 3.2 11.2 3.5 11.4 4.2L13.6 16.5H6.4Z"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linejoin="round"
      />
      <path
        d="M10 13.4L14.8 6.6"
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
      />
      <circle cx="13.3" cy="8.7" r="1.35" fill="currentColor" />
    </svg>
  );
}

export const GITHUB_REPO_URL = "https://github.com/tommyyzhao/choir-dio";

export function IconGitHub(props: UiIconProps) {
  const s = props.size ?? 18;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <path d="M12 1.5C6.2 1.5 1.5 6.2 1.5 12c0 4.64 3.01 8.58 7.18 9.97.53.1.72-.23.72-.51 0-.25-.01-1.08-.01-1.96-2.92.63-3.54-1.24-3.54-1.24-.48-1.21-1.17-1.53-1.17-1.53-.95-.65.07-.64.07-.64 1.05.07 1.61 1.08 1.61 1.08.94 1.6 2.46 1.14 3.06.87.09-.68.37-1.14.67-1.4-2.33-.26-4.78-1.17-4.78-5.19 0-1.15.41-2.08 1.08-2.82-.11-.27-.47-1.33.1-2.78 0 0 .88-.28 2.89 1.08a10.1 10.1 0 0 1 2.63-.35c.89 0 1.79.12 2.63.35 2.01-1.36 2.89-1.08 2.89-1.08.57 1.45.21 2.51.1 2.78.67.74 1.08 1.67 1.08 2.82 0 4.03-2.46 4.92-4.8 5.18.38.33.72.97.72 1.95 0 1.41-.01 2.54-.01 2.89 0 .28.19.61.73.51A10.5 10.5 0 0 0 22.5 12C22.5 6.2 17.8 1.5 12 1.5Z" />
    </svg>
  );
}
