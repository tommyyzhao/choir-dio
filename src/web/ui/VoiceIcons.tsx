import type { ComponentChildren } from "preact";
import type { PartName } from "../../shared/baml.js";
import type { IconFamily } from "../theme/styles.js";

export type VoiceIconMood = "idle" | "active" | "singing" | "in-pocket" | "sharp" | "flat";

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
      // Chubby songbird Lark + floating note spark
      return (
        <>
          <path
            d="M7 17.5C5.5 14 7.5 9.2 12 8.2C11.2 6.8 12.6 5.4 14 6.5C15.5 7.5 18 8.8 19.6 11.4C21.2 14 20.5 19 17.2 21C13.6 23.2 8.2 21.8 7 17.5Z"
            fill="currentColor"
          />
          <path
            d="M19.8 11.8L23 11.3L20.3 13.7Z"
            fill="currentColor"
            opacity="0.88"
            stroke-linejoin="round"
          />
          <path d="M5 13.5L7.6 15.2L4.6 16.5Z" fill="currentColor" opacity="0.82" />
          <path
            d="M10.2 15.5C10.8 13.5 13.8 13.2 15.2 15.2C14.2 18 11 18.2 10.2 15.5Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.34"
          />
          <circle cx="16.4" cy="11.6" r="1.2" fill="var(--critter-eye, #1E2233)" />
          <circle cx="16.8" cy="11.2" r="0.4" fill="var(--critter-shine, #FFFFFF)" />
          <ellipse cx="15.3" cy="13.5" rx="1.35" ry="0.85" fill="#FDA4AF" opacity="0.72" />
          <path
            d="M21.2 7.5V4.4L23.8 3.9"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linecap="round"
            fill="none"
          />
          <circle cx="20.4" cy="7.9" r="1.1" fill="currentColor" />
        </>
      );
    case "Alto":
      // Serene plump Dove with closed smiling eye & gentle wing
      return (
        <>
          <path
            d="M5.2 17.8C6.6 17 7.6 15.4 8.2 13.2C9.1 9.5 12.6 7.5 16.2 8.5C19.6 9.4 21.4 13 20.6 16.8C19.6 20.8 14.5 22.8 9.8 21.6C7.2 20.9 4.5 19.3 5.2 17.8Z"
            fill="currentColor"
          />
          <path
            d="M10.5 14.6C12 11.4 15.8 11.6 16.4 14.8C14.8 17.2 11.6 17.2 10.5 14.6Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.38"
          />
          <path d="M20.4 12.6L23 13.4L20.2 14.5Z" fill="currentColor" opacity="0.88" />
          <path
            d="M15.8 11.5C16.3 10.8 17.4 10.8 17.9 11.5"
            stroke="var(--critter-eye, #1E2233)"
            stroke-width="1.3"
            stroke-linecap="round"
            fill="none"
          />
          <ellipse cx="17.2" cy="13.4" rx="1.3" ry="0.85" fill="#FDA4AF" opacity="0.7" />
        </>
      );
    case "Tenor":
      // Friendly rounded Fox with perked ears & cream muzzle
      return (
        <>
          <path d="M7.2 11.5L6.5 5.3L11.8 8.3Z" fill="currentColor" stroke-linejoin="round" />
          <path d="M20.8 11.5L21.5 5.3L16.2 8.3Z" fill="currentColor" stroke-linejoin="round" />
          <path d="M8.1 10.2L7.7 7L10.6 8.8Z" fill="var(--critter-shine, #FFFFFF)" opacity="0.4" />
          <path
            d="M19.9 10.2L20.3 7L17.4 8.8Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.4"
          />
          <ellipse cx="14" cy="15.2" rx="8.2" ry="6.7" fill="currentColor" />
          <path
            d="M7.4 16.8C9.2 15.2 11.8 16.2 14 18.2C16.2 16.2 18.8 15.2 20.6 16.8C19.2 20.3 16.5 21.9 14 21.9C11.5 21.9 8.8 20.3 7.4 16.8Z"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.52"
          />
          <circle cx="10.8" cy="13.8" r="1.15" fill="var(--critter-eye, #1E2233)" />
          <circle cx="17.2" cy="13.8" r="1.15" fill="var(--critter-eye, #1E2233)" />
          <circle cx="14" cy="16.6" r="1.25" fill="var(--critter-eye, #1E2233)" />
          <ellipse cx="9.2" cy="15.7" rx="1.25" ry="0.8" fill="#FDA4AF" opacity="0.65" />
          <ellipse cx="18.8" cy="15.7" rx="1.25" ry="0.8" fill="#FDA4AF" opacity="0.65" />
        </>
      );
    case "Bass":
      // Cozy Teddy Bear with round ears & bow tie
      return (
        <>
          <circle cx="7.6" cy="9.2" r="3.2" fill="currentColor" />
          <circle cx="20.4" cy="9.2" r="3.2" fill="currentColor" />
          <circle cx="7.6" cy="9.2" r="1.6" fill="var(--critter-shine, #FFFFFF)" opacity="0.35" />
          <circle cx="20.4" cy="9.2" r="1.6" fill="var(--critter-shine, #FFFFFF)" opacity="0.35" />
          <circle cx="14" cy="15.2" r="7.5" fill="currentColor" />
          <ellipse
            cx="14"
            cy="17.2"
            rx="3.4"
            ry="2.5"
            fill="var(--critter-shine, #FFFFFF)"
            opacity="0.46"
          />
          <circle cx="10.9" cy="13.6" r="1.15" fill="var(--critter-eye, #1E2233)" />
          <circle cx="17.1" cy="13.6" r="1.15" fill="var(--critter-eye, #1E2233)" />
          <ellipse cx="14" cy="16.4" rx="1.25" ry="0.88" fill="var(--critter-eye, #1E2233)" />
          <path
            d="M11 22.8L14 21.5L17 22.8L16.5 24.4L14 23.2L11.5 24.4Z"
            fill="currentColor"
            opacity="0.88"
          />
        </>
      );
  }
}

export function VoiceIcon(props: VoiceIconProps) {
  const size = props.size ?? 22;
  const mood = props.mood ?? "idle";
  const moodClass = mood !== "idle" ? `voice-icon-${mood}` : "";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      aria-hidden="true"
      class={`voice-icon ${moodClass} ${props.class ?? ""}`.trim()}
    >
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

export function IconSparkles(props: UiIconProps) {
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
      <path d="M9.5 2.5L11 7L15.5 8.5L11 10L9.5 14.5L8 10L3.5 8.5L8 7Z" />
      <path
        d="M15.8 11.5L16.5 13.5L18.5 14.2L16.5 14.9L15.8 16.9L15.1 14.9L13.1 14.2L15.1 13.5Z"
        opacity="0.82"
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
  const s = props.size ?? 15;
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
  const s = props.size ?? 15;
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

export function IconNote(props: UiIconProps) {
  const s = props.size ?? 15;
  return (
    <svg
      width={s}
      height={s}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      class={props.class}
    >
      <ellipse cx="7.6" cy="14.8" rx="3" ry="2.3" transform="rotate(-18 7.6 14.8)" />
      <path
        d="M10.1 14.2V4.6L15.4 6.2"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

export function IconLoop(props: UiIconProps) {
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

export function IconVoices(props: UiIconProps) {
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
      <circle cx="7.2" cy="7.4" r="2.3" fill="currentColor" opacity="0.88" />
      <circle cx="12.8" cy="7.4" r="2.3" fill="currentColor" opacity="0.62" />
      <path
        d="M3.4 15.2C3.8 12.6 5.4 11.4 7.2 11.4C9 11.4 10.6 12.6 11 15.2"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
      />
      <path
        d="M10.8 14.8C11.3 12.7 12.2 11.6 13.6 11.6C15 11.6 16.1 12.8 16.5 14.8"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        opacity="0.65"
      />
    </svg>
  );
}
