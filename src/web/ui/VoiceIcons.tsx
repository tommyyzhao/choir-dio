import type { ComponentChildren } from "preact";
import type { PartName } from "../../shared/baml.js";
import type { IconFamily } from "../theme/styles.js";

export type VoiceIconMood = "idle" | "active" | "singing" | "in-pocket" | "sharp" | "flat";

export interface VoiceIconProps {
  family: IconFamily;
  part: PartName;
  size?: number;
  mood?: VoiceIconMood;
  class?: string;
}

function renderCritter(part: PartName): ComponentChildren {
  switch (part) {
    case "Soprano":
      // Chubby songbird Lark + tiny floating note spark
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
            strokeLinejoin="round"
          />
          <path d="M5 13.5L7.6 15.2L4.6 16.5Z" fill="currentColor" opacity="0.82" />
          <path
            d="M10.2 15.5C10.8 13.5 13.8 13.2 15.2 15.2C14.2 18 11 18.2 10.2 15.5Z"
            fill="#FFFFFF"
            opacity="0.34"
          />
          <circle cx="16.4" cy="11.6" r="1.15" fill="#1E2233" />
          <circle cx="16.8" cy="11.2" r="0.38" fill="#FFFFFF" />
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
            fill="#FFFFFF"
            opacity="0.38"
          />
          <path d="M20.4 12.6L23 13.4L20.2 14.5Z" fill="currentColor" opacity="0.88" />
          <path
            d="M15.8 11.5C16.3 10.8 17.4 10.8 17.9 11.5"
            stroke="#1E2233"
            stroke-width="1.25"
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
          <path d="M7.2 11.5L6.5 5.3L11.8 8.3Z" fill="currentColor" strokeLinejoin="round" />
          <path d="M20.8 11.5L21.5 5.3L16.2 8.3Z" fill="currentColor" strokeLinejoin="round" />
          <path d="M8.1 10.2L7.7 7L10.6 8.8Z" fill="#FFFFFF" opacity="0.4" />
          <path d="M19.9 10.2L20.3 7L17.4 8.8Z" fill="#FFFFFF" opacity="0.4" />
          <ellipse cx="14" cy="15.2" rx="8.2" ry="6.7" fill="currentColor" />
          <path
            d="M7.4 16.8C9.2 15.2 11.8 16.2 14 18.2C16.2 16.2 18.8 15.2 20.6 16.8C19.2 20.3 16.5 21.9 14 21.9C11.5 21.9 8.8 20.3 7.4 16.8Z"
            fill="#FFFFFF"
            opacity="0.52"
          />
          <circle cx="10.8" cy="13.8" r="1.1" fill="#1E2233" />
          <circle cx="17.2" cy="13.8" r="1.1" fill="#1E2233" />
          <circle cx="14" cy="16.6" r="1.25" fill="#1E2233" />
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
          <circle cx="7.6" cy="9.2" r="1.6" fill="#FFFFFF" opacity="0.35" />
          <circle cx="20.4" cy="9.2" r="1.6" fill="#FFFFFF" opacity="0.35" />
          <circle cx="14" cy="15.2" r="7.5" fill="currentColor" />
          <ellipse cx="14" cy="17.2" rx="3.4" ry="2.5" fill="#FFFFFF" opacity="0.46" />
          <circle cx="10.9" cy="13.6" r="1.1" fill="#1E2233" />
          <circle cx="17.1" cy="13.6" r="1.1" fill="#1E2233" />
          <ellipse cx="14" cy="16.4" rx="1.2" ry="0.85" fill="#1E2233" />
          <path
            d="M11 22.8L14 21.5L17 22.8L16.5 24.4L14 23.2L11.5 24.4Z"
            fill="currentColor"
            opacity="0.88"
          />
        </>
      );
  }
}

function renderCelestial(part: PartName): ComponentChildren {
  switch (part) {
    case "Soprano":
      // Smiling Morning Star + floating sparkle
      return (
        <>
          <path
            d="M14 4.2L16.3 10.6L22.8 11.4L17.4 15.3L19.1 21.8L14 18.1L8.9 21.8L10.6 15.3L5.2 11.4L11.7 10.6Z"
            fill="currentColor"
            strokeLinejoin="round"
          />
          <circle cx="12.2" cy="13.2" r="0.95" fill="#1E2233" />
          <circle cx="15.8" cy="13.2" r="0.95" fill="#1E2233" />
          <path
            d="M12.5 15.1C13.3 15.9 14.7 15.9 15.5 15.1"
            stroke="#1E2233"
            stroke-width="1.15"
            stroke-linecap="round"
            fill="none"
          />
          <circle cx="22.8" cy="6.2" r="1.35" fill="currentColor" opacity="0.7" />
        </>
      );
    case "Alto":
      // Luminous Vesper Rose blossom
      return (
        <>
          <circle cx="14" cy="8.2" r="4.1" fill="currentColor" opacity="0.85" />
          <circle cx="19.5" cy="12.3" r="4.1" fill="currentColor" opacity="0.85" />
          <circle cx="17.4" cy="18.6" r="4.1" fill="currentColor" opacity="0.9" />
          <circle cx="10.6" cy="18.6" r="4.1" fill="currentColor" opacity="0.9" />
          <circle cx="8.5" cy="12.3" r="4.1" fill="currentColor" opacity="0.85" />
          <circle cx="14" cy="14" r="4.1" fill="#FFFFFF" opacity="0.35" />
          <circle cx="14" cy="14" r="2.2" fill="currentColor" />
        </>
      );
    case "Tenor":
      // Curled acoustic Tide Wave + pearl droplet
      return (
        <>
          <path
            d="M4.5 18.2C6.8 18.2 8.2 11 13.6 10.4C17.8 9.9 19.6 13.4 17.6 15.4C15.9 17.1 13.4 15.7 14 14C11.4 14.4 10.2 19.4 15.2 20.6C19.6 21.6 22.8 18.6 23.5 16.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2.9"
            stroke-linecap="round"
          />
          <path
            d="M6.2 21.8C9.8 20.6 13.4 22.8 17.4 21.8C19.8 21.2 21.6 21.4 23 22"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            opacity="0.6"
          />
          <circle cx="19.6" cy="7.6" r="2" fill="currentColor" opacity="0.82" />
        </>
      );
    case "Bass":
      // Serene Crescent Moon + companion star
      return (
        <>
          <path
            d="M17.2 5.4C11.8 5.8 7.5 10.2 7.5 15.6C7.5 21.2 12.1 24.4 18 23.2C14.1 21.8 12.4 17.8 13.2 13.8C13.9 10.2 16 7.4 17.2 5.4Z"
            fill="currentColor"
          />
          <path
            d="M20.2 8.4L21 10.4L23 11.2L21 12L20.2 14L19.4 12L17.4 11.2L19.4 10.4Z"
            fill="currentColor"
            opacity="0.88"
          />
          <circle cx="21.5" cy="17.8" r="1.2" fill="currentColor" opacity="0.6" />
        </>
      );
  }
}

function renderMusical(part: PartName): ComponentChildren {
  switch (part) {
    case "Soprano":
      // Smiling Handbell Chime + gentle sound waves
      return (
        <>
          <circle cx="14" cy="5.5" r="1.8" fill="currentColor" />
          <path
            d="M8.5 13C8.5 9.2 10.9 7 14 7C17.1 7 19.5 9.2 19.5 13C19.5 16.5 21.2 18.2 22.2 19.4H5.8C6.8 18.2 8.5 16.5 8.5 13Z"
            fill="currentColor"
          />
          <circle cx="14" cy="21.2" r="2.1" fill="currentColor" opacity="0.82" />
          <circle cx="12.1" cy="13.2" r="0.9" fill="#FFFFFF" />
          <circle cx="15.9" cy="13.2" r="0.9" fill="#FFFFFF" />
          <path
            d="M4.2 11.5C3.4 13.4 3.4 15.4 4.2 17.3M23.8 11.5C24.6 13.4 24.6 15.4 23.8 17.3"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            fill="none"
            opacity="0.7"
          />
        </>
      );
    case "Alto":
      // Happy Beamed Eighth-Note Duo
      return (
        <>
          <path
            d="M10.8 17.5V8.4L21.5 6.4V15.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <ellipse
            cx="8.4"
            cy="18.6"
            rx="3.4"
            ry="2.7"
            transform="rotate(-16 8.4 18.6)"
            fill="currentColor"
          />
          <ellipse
            cx="19.1"
            cy="16.6"
            rx="3.4"
            ry="2.7"
            transform="rotate(-16 19.1 16.6)"
            fill="currentColor"
          />
          <circle cx="7.9" cy="18.3" r="0.75" fill="#FFFFFF" />
          <circle cx="18.6" cy="16.3" r="0.75" fill="#FFFFFF" />
        </>
      );
    case "Tenor":
      // Warm Sanctuary Lyre
      return (
        <>
          <path
            d="M8.4 8.5C6.8 12.2 7.5 18.2 14 21.4C20.5 18.2 21.2 12.2 19.6 8.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2.6"
            stroke-linecap="round"
          />
          <path d="M7.2 8.2H20.8" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" />
          <path
            d="M11.8 8.5V19M14 8.5V20.5M16.2 8.5V19"
            stroke="currentColor"
            stroke-width="1.35"
            opacity="0.72"
          />
          <circle cx="14" cy="22.4" r="1.9" fill="currentColor" />
        </>
      );
    case "Bass":
      // Plump Organ Pipe Trio
      return (
        <>
          <rect
            x="6"
            y="10.2"
            width="4.4"
            height="12.6"
            rx="2.2"
            fill="currentColor"
            opacity="0.75"
          />
          <rect x="11.8" y="5.6" width="4.4" height="17.2" rx="2.2" fill="currentColor" />
          <rect
            x="17.6"
            y="8.4"
            width="4.4"
            height="14.4"
            rx="2.2"
            fill="currentColor"
            opacity="0.85"
          />
          <path d="M12.8 19.2H15.2" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round" />
          <circle cx="14" cy="11.2" r="0.9" fill="#FFFFFF" opacity="0.75" />
        </>
      );
  }
}

function renderBotanical(part: PartName): ComponentChildren {
  switch (part) {
    case "Soprano":
      // Poetic Lark Wing + Floating Diamond Spark
      return (
        <>
          <path
            d="M5.5 19.5C6.5 12.5 12.5 6.8 21.5 6.5C19.8 10.8 16.5 13 13 13.8C16.2 13.8 18.4 14.8 19.5 16.2C15.5 19.5 10 20.6 5.5 19.5Z"
            fill="currentColor"
          />
          <path d="M21.8 17.5L23.1 19.5L21.8 21.5L20.5 19.5Z" fill="currentColor" opacity="0.78" />
        </>
      );
    case "Alto":
      // Wild Rosebud & Leaves
      return (
        <>
          <path
            d="M9 12.2C9 8.2 11.4 5.8 14 5.8C16.6 5.8 19 8.2 19 12.2C19 15.8 16.8 18.2 14 18.2C11.2 18.2 9 15.8 9 12.2Z"
            fill="currentColor"
          />
          <path
            d="M11.6 9.8C12.8 8.4 15.2 8.4 16.4 9.8"
            stroke="#FFFFFF"
            stroke-width="1.4"
            stroke-linecap="round"
            fill="none"
            opacity="0.6"
          />
          <path d="M14 18V23" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
          <path
            d="M14 19.5C11 19.5 8.5 17.5 8.5 15.2C10.8 15.4 13 16.9 14 19.5Z"
            fill="currentColor"
            opacity="0.78"
          />
          <path
            d="M14 19.5C17 19.5 19.5 17.5 19.5 15.2C17.2 15.4 15 16.9 14 19.5Z"
            fill="currentColor"
            opacity="0.78"
          />
        </>
      );
    case "Tenor":
      // River Reed & Tranquil Ripples
      return (
        <>
          <path
            d="M10.5 18.2C10.5 12 12.5 7.5 16.2 5.2C15.8 10 14.5 14.4 11.8 18.2Z"
            fill="currentColor"
          />
          <path
            d="M15.2 18.4C15.6 13.8 17.4 10.6 20.6 8.8C20 12.5 18.4 15.8 15.8 18.4Z"
            fill="currentColor"
            opacity="0.72"
          />
          <path
            d="M5.8 20.2C9.2 19.2 12.6 21.4 16.4 20.2C18.6 19.6 20.8 19.8 22.4 20.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          />
          <path
            d="M8.5 23.2C11.4 22.4 14.4 24 17.8 23.2"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            opacity="0.6"
          />
        </>
      );
    case "Bass":
      // Lancet Cathedral Arch & Hanging Bell
      return (
        <>
          <path
            d="M7 22.5V13.8C7 9.4 10.5 5.8 14 4.8C17.5 5.8 21 9.4 21 13.8V22.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2.1"
            stroke-linecap="round"
          />
          <path
            d="M10.8 15.5C10.8 12.6 12.2 11 14 11C15.8 11 17.2 12.6 17.2 15.5L18.5 19H9.5Z"
            fill="currentColor"
          />
          <circle cx="14" cy="20.6" r="1.35" fill="currentColor" opacity="0.85" />
        </>
      );
  }
}

function renderPlush(part: PartName): ComponentChildren {
  switch (part) {
    case "Soprano":
      // Glossy Plush Crown Gem
      return (
        <>
          <path
            d="M6.2 18.8L5.4 10.2L10.2 13.6L14 7.5L17.8 13.6L22.6 10.2L21.8 18.8C21.6 20.5 20.1 21.5 18.2 21.5H9.8C7.9 21.5 6.4 20.5 6.2 18.8Z"
            fill="currentColor"
            strokeLinejoin="round"
          />
          <circle cx="5.4" cy="9.2" r="1.5" fill="currentColor" />
          <circle cx="14" cy="6.2" r="1.7" fill="currentColor" />
          <circle cx="22.6" cy="9.2" r="1.5" fill="currentColor" />
          <path
            d="M9.6 18.2H18.4"
            stroke="#FFFFFF"
            stroke-width="1.8"
            stroke-linecap="round"
            opacity="0.55"
          />
        </>
      );
    case "Alto":
      // Puffy Glazed Heart Gem + Note Highlight
      return (
        <>
          <path
            d="M14 22.6C14 22.6 5.2 17.2 5.2 11C5.2 7.8 7.7 5.6 10.5 5.6C12.3 5.6 13.4 6.6 14 7.8C14.6 6.6 15.7 5.6 17.5 5.6C20.3 5.6 22.8 7.8 22.8 11C22.8 17.2 14 22.6 14 22.6Z"
            fill="currentColor"
          />
          <ellipse
            cx="9.6"
            cy="9.4"
            rx="1.8"
            ry="1"
            transform="rotate(-32 9.6 9.4)"
            fill="#FFFFFF"
            opacity="0.62"
          />
          <circle cx="14.5" cy="14.6" r="1.7" fill="#FFFFFF" opacity="0.88" />
          <path
            d="M16 14.5V10.4L18.2 10"
            stroke="#FFFFFF"
            stroke-width="1.4"
            stroke-linecap="round"
            fill="none"
          />
        </>
      );
    case "Tenor":
      // Puffy Teal Droplet / Wave Pearl
      return (
        <>
          <rect x="5" y="5" width="18" height="18" rx="6.5" fill="currentColor" />
          <ellipse
            cx="9.6"
            cy="8.4"
            rx="2.4"
            ry="1.1"
            transform="rotate(-15 9.6 8.4)"
            fill="#FFFFFF"
            opacity="0.5"
          />
          <path
            d="M7.6 14.8C9.8 12.6 12.2 12.6 14 14.5C15.8 16.4 18.2 16.4 20.4 14.2"
            fill="none"
            stroke="#FFFFFF"
            stroke-width="2"
            stroke-linecap="round"
          />
          <path
            d="M8.8 18.2C10.8 16.7 13 16.8 14.6 18.2C16.2 19.6 18 19.4 19.4 18"
            fill="none"
            stroke="#FFFFFF"
            stroke-width="1.6"
            stroke-linecap="round"
            opacity="0.7"
          />
        </>
      );
    case "Bass":
      // Puffy Shield Gem with Bass Clef Emblem
      return (
        <>
          <path
            d="M14 4.8L21.8 7.6V13.8C21.8 18.6 18.2 21.8 14 23.4C9.8 21.8 6.2 18.6 6.2 13.8V7.6Z"
            fill="currentColor"
            strokeLinejoin="round"
          />
          <circle cx="11.2" cy="12" r="1.7" fill="#FFFFFF" />
          <path
            d="M11.6 12C13.8 10 17.2 11 17 14C16.8 16.5 14 18.2 11 19.2"
            fill="none"
            stroke="#FFFFFF"
            stroke-width="1.9"
            stroke-linecap="round"
          />
          <circle cx="19" cy="11.8" r="0.95" fill="#FFFFFF" />
          <circle cx="19" cy="14.8" r="0.95" fill="#FFFFFF" />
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
      {props.family === "critters" && renderCritter(props.part)}
      {props.family === "celestial" && renderCelestial(props.part)}
      {props.family === "musical" && renderMusical(props.part)}
      {props.family === "botanical" && renderBotanical(props.part)}
      {props.family === "plush" && renderPlush(props.part)}
    </svg>
  );
}

interface UiIconProps {
  size?: number;
  class?: string;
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
