import { PART_NAMES, type PartName } from "../../shared/baml.js";
import { getPartColors } from "../theme/palettes.js";
import type { DesignStyleSpec } from "../theme/styles.js";
import { VoiceIcon } from "./VoiceIcons.js";

export interface LiquidPartPickerProps {
  selectedPart: PartName;
  style: DesignStyleSpec;
  onSelect: (part: PartName) => void;
  testIdPrefix: string;
  ariaLabel?: string;
  ariaLabelPrefix?: string;
  compact?: boolean;
  showNicknames?: boolean;
}

/**
 * Tactile 4-part voice switcher with spring-gliding liquid lens and voice icons,
 * preserving native <button> semantics and aria-pressed state.
 */
export function LiquidPartPicker(props: LiquidPartPickerProps) {
  const activeIdx = Math.max(0, PART_NAMES.indexOf(props.selectedPart));
  const activeTokens = getPartColors(props.selectedPart, props.style.palette);

  return (
    <fieldset
      class={`liquid-part-picker ${props.compact ? "liquid-part-picker-compact" : ""}`.trim()}
      aria-label={props.ariaLabel ?? "Voice part"}
      style={{
        "--active-idx": String(activeIdx),
        "--active-color": activeTokens.main,
        "--active-glow": activeTokens.glow,
      }}
    >
      <div class="liquid-part-grid">
        <div class="liquid-part-lens-track" aria-hidden="true">
          <span
            class="liquid-part-lens"
            style={{
              background: activeTokens.main,
              boxShadow: `0 6px 18px ${activeTokens.glow}, inset 0 1px 0 rgba(255, 255, 255, 0.42)`,
            }}
          />
        </div>

        {PART_NAMES.map((part) => {
          const active = props.selectedPart === part;
          const tokens = getPartColors(part, props.style.palette);
          const nickname = props.style.partNicknames[part];
          return (
            <button
              key={part}
              type="button"
              class={`liquid-part-btn ${active ? "liquid-part-btn-active" : ""}`}
              aria-pressed={active}
              aria-label={props.ariaLabelPrefix ? `${props.ariaLabelPrefix}${part}` : part}
              data-testid={`${props.testIdPrefix}-${part}`}
              style={active ? undefined : { color: tokens.main }}
              onClick={() => props.onSelect(part)}
            >
              <VoiceIcon
                family={props.style.iconFamily}
                part={part}
                size={props.compact ? 24 : 28}
                mood={active ? "active" : "idle"}
              />
              <span class="liquid-part-text">
                <span class="liquid-part-name">{part}</span>
                {props.showNicknames && <span class="liquid-part-nick">{nickname}</span>}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
