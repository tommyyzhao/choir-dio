import { useEffect } from "preact/hooks";
import type { PitchZoomMode, TimbreId } from "../../shared/player-contracts.js";

export interface SettingsPopoverProps {
  open: boolean;
  timbre: TimbreId;
  tempoScale: number;
  countInEnabled: boolean;
  zoomMode: PitchZoomMode;
  onChangeTimbre: (timbre: TimbreId) => void;
  onChangeTempo: (tempoScale: number) => void;
  onToggleCountIn: (enabled: boolean) => void;
  onChangeZoom: (zoomMode: PitchZoomMode) => void;
  onClose: () => void;
}

const TEMPO_OPTIONS: readonly { label: string; value: number }[] = [
  { label: "75%", value: 0.75 },
  { label: "85%", value: 0.85 },
  { label: "100%", value: 1 },
];

export function SettingsPopover(props: SettingsPopoverProps) {
  useEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.open, props.onClose]);

  if (!props.open) return null;

  return (
    <div
      class="modal-backdrop"
      style={{ background: "transparent", alignItems: "flex-start", justifyContent: "flex-end" }}
    >
      <button
        type="button"
        class="modal-backdrop-dismiss"
        aria-label="Close settings"
        onClick={props.onClose}
      />
      <div
        class="popover-panel"
        role="dialog"
        aria-label="Rehearsal Settings"
        data-testid="settings-popover"
      >
        <div class="sheet-header">
          <h2 class="sheet-title" style={{ fontSize: "17px" }}>
            Rehearsal Settings
          </h2>
          <button
            type="button"
            class="btn btn-ghost"
            aria-label="Close settings"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <div class="setting-group">
          <span class="setting-label">Timbre</span>
          <fieldset class="dock-segmented" aria-label="Timbre">
            <button
              type="button"
              class={`dock-seg-btn ${props.timbre === "piano" ? "dock-seg-btn-active" : ""}`}
              aria-pressed={props.timbre === "piano"}
              onClick={() => props.onChangeTimbre("piano")}
            >
              Piano
            </button>
            <button
              type="button"
              class={`dock-seg-btn ${props.timbre === "pad" ? "dock-seg-btn-active" : ""}`}
              aria-pressed={props.timbre === "pad"}
              onClick={() => props.onChangeTimbre("pad")}
            >
              Warm Pad
            </button>
          </fieldset>
        </div>

        <div class="setting-group">
          <span class="setting-label">Tempo</span>
          <fieldset class="dock-segmented" aria-label="Tempo">
            {TEMPO_OPTIONS.map((opt) => {
              const active = Math.abs(props.tempoScale - opt.value) < 0.01;
              return (
                <button
                  key={opt.label}
                  type="button"
                  class={`dock-seg-btn ${active ? "dock-seg-btn-active" : ""}`}
                  aria-pressed={active}
                  onClick={() => props.onChangeTempo(opt.value)}
                >
                  {opt.label}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div class="setting-group">
          <span class="setting-label">Count-in (2-beat breath)</span>
          <fieldset class="dock-segmented" aria-label="Count-in">
            <button
              type="button"
              class={`dock-seg-btn ${props.countInEnabled ? "dock-seg-btn-active" : ""}`}
              aria-pressed={props.countInEnabled}
              onClick={() => props.onToggleCountIn(true)}
            >
              On
            </button>
            <button
              type="button"
              class={`dock-seg-btn ${!props.countInEnabled ? "dock-seg-btn-active" : ""}`}
              aria-pressed={!props.countInEnabled}
              onClick={() => props.onToggleCountIn(false)}
            >
              Off
            </button>
          </fieldset>
        </div>

        <div class="setting-group">
          <span class="setting-label">Zoom</span>
          <fieldset class="dock-segmented" aria-label="Zoom">
            <button
              type="button"
              class={`dock-seg-btn ${props.zoomMode === "my-part" ? "dock-seg-btn-active" : ""}`}
              aria-pressed={props.zoomMode === "my-part"}
              onClick={() => props.onChangeZoom("my-part")}
            >
              My Part
            </button>
            <button
              type="button"
              class={`dock-seg-btn ${props.zoomMode === "full-satb" ? "dock-seg-btn-active" : ""}`}
              aria-pressed={props.zoomMode === "full-satb"}
              onClick={() => props.onChangeZoom("full-satb")}
            >
              All Four Parts
            </button>
          </fieldset>
        </div>
      </div>
    </div>
  );
}
