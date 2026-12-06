import { useEffect } from "preact/hooks";
import type { PartName, SongScore } from "../../shared/baml.js";
import type { PitchZoomMode, TimbreId } from "../../shared/player-contracts.js";
import { formatVersePreview } from "../notation/engraver.js";
import type { DesignStyleSpec } from "../theme/styles.js";
import { LiquidPartPicker } from "./LiquidPartPicker.js";

export interface SettingsSectionPill {
  label: string;
  startBeat: number;
  phraseIndex: number;
}

export interface MicDeviceOption {
  deviceId: string;
  label: string;
}

export interface SettingsPopoverProps {
  open: boolean;
  score: SongScore | null;
  myPart: PartName;
  designStyle: DesignStyleSpec;
  activeVerseNumber: number;
  activePhraseIndex: number;
  sectionPills: readonly SettingsSectionPill[];
  timbre: TimbreId;
  tempoScale: number;
  countInEnabled: boolean;
  loopSong: boolean;
  zoomMode: PitchZoomMode;
  micEnabled: boolean;
  micDevices: readonly MicDeviceOption[];
  selectedMicDeviceId: string | null;
  activeMicLabel: string | null;
  micInputLevel: number;
  onSelectPart: (part: PartName) => void;
  onSelectVerse: (verseNumber: number) => void;
  onJumpSection: (phraseIndex: number) => void;
  onChangeTimbre: (timbre: TimbreId) => void;
  onChangeTempo: (tempoScale: number) => void;
  onToggleCountIn: (enabled: boolean) => void;
  onToggleLoopSong: (enabled: boolean) => void;
  onChangeZoom: (zoomMode: PitchZoomMode) => void;
  onSelectMicDevice: (deviceId: string | null) => void;
  onClose: () => void;
}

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

  const defaultBpm = Math.max(40, Math.round(props.score?.default_bpm ?? 92));
  const minBpm = Math.max(40, Math.round(defaultBpm * 0.55));
  const maxBpm = Math.min(180, Math.round(defaultBpm * 1.35));
  const currentBpm = Math.max(minBpm, Math.min(maxBpm, Math.round(defaultBpm * props.tempoScale)));
  const isTempoModified = currentBpm !== defaultBpm;

  const setBpm = (nextBpm: number) => {
    const clamped = Math.max(minBpm, Math.min(maxBpm, Math.round(nextBpm)));
    props.onChangeTempo(clamped / defaultBpm);
  };

  const verses = props.score?.is_strophic ? (props.score.verses ?? []) : [];
  const showVerses = verses.length > 1;
  const showSections = Boolean(props.score && props.sectionPills.length > 1);

  return (
    <div
      class="modal-backdrop"
      style={{
        background: "rgba(16, 17, 25, 0.24)",
        alignItems: "flex-start",
        justifyContent: "flex-end",
      }}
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
            class="btn btn-ghost btn-icon-round"
            aria-label="Close settings"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <div class="setting-group">
          <span class="setting-label">Your Voice Part</span>
          <LiquidPartPicker
            selectedPart={props.myPart}
            style={props.designStyle}
            onSelect={props.onSelectPart}
            testIdPrefix="my-part"
            ariaLabel="Your Voice Part"
            ariaLabelPrefix="Your Part "
            compact
          />
        </div>

        <div class="setting-group">
          <div class="setting-label-row">
            <span class="setting-label">Metronome Tempo</span>
            <div class="bpm-header-right">
              <strong class="bpm-value-readout" data-testid="settings-bpm-value">
                {currentBpm} BPM
              </strong>
              {isTempoModified && (
                <button
                  type="button"
                  class="bpm-reset-btn"
                  data-testid="bpm-reset-btn"
                  onClick={() => props.onChangeTempo(1)}
                >
                  Reset ({defaultBpm})
                </button>
              )}
            </div>
          </div>
          <div class="bpm-slider-row">
            <button
              type="button"
              class="bpm-nudge-btn"
              aria-label="Decrease tempo by 2 BPM"
              onClick={() => setBpm(currentBpm - 2)}
            >
              −
            </button>
            <input
              type="range"
              class="bpm-slider"
              aria-label="Tempo in beats per minute"
              data-testid="bpm-slider"
              min={minBpm}
              max={maxBpm}
              step={1}
              value={currentBpm}
              onInput={(e) => setBpm(Number((e.target as HTMLInputElement).value))}
            />
            <button
              type="button"
              class="bpm-nudge-btn"
              aria-label="Increase tempo by 2 BPM"
              onClick={() => setBpm(currentBpm + 2)}
            >
              +
            </button>
          </div>
          <div class="bpm-scale-ticks" aria-hidden="true">
            <span>{minBpm}</span>
            <span>Default · {defaultBpm}</span>
            <span>{maxBpm}</span>
          </div>
        </div>

        {showVerses && (
          <div class="setting-group">
            <span class="setting-label">Active Verse</span>
            <fieldset class="settings-verse-list" aria-label="Verses">
              {verses.map((v) => {
                const active = props.activeVerseNumber === v.verse_number;
                const snippet = props.score?.lyrics_enabled ? formatVersePreview(v, 5) : "";
                return (
                  <button
                    key={`v-${v.verse_number}`}
                    type="button"
                    class={`settings-verse-btn ${active ? "settings-verse-btn-active" : ""}`}
                    aria-pressed={active}
                    data-testid={`verse-btn-${v.verse_number}`}
                    onClick={() => props.onSelectVerse(v.verse_number)}
                  >
                    <span class="verse-pill-num">Verse {v.verse_number}</span>
                    {snippet && <span class="verse-pill-snippet">{snippet}</span>}
                  </button>
                );
              })}
            </fieldset>
          </div>
        )}

        {showSections && (
          <div class="setting-group">
            <span class="setting-label">Jump to Section</span>
            <fieldset class="settings-section-pills" aria-label="Sections">
              {props.sectionPills.map((sec) => {
                const isActive = props.activePhraseIndex === sec.phraseIndex;
                return (
                  <button
                    key={`${sec.phraseIndex}-${sec.label}`}
                    type="button"
                    class={`section-pill ${isActive ? "section-pill-active" : ""}`}
                    aria-pressed={isActive}
                    data-testid={`section-pill-${sec.phraseIndex}`}
                    onClick={() => {
                      props.onJumpSection(sec.phraseIndex);
                      props.onClose();
                    }}
                  >
                    {sec.label}
                  </button>
                );
              })}
            </fieldset>
          </div>
        )}

        <div class="setting-group">
          <span class="setting-label">Instrument</span>
          <fieldset class="segmented-track" aria-label="Timbre">
            <button
              type="button"
              class={`segmented-item ${props.timbre === "piano" ? "segmented-item-active" : ""}`}
              aria-pressed={props.timbre === "piano"}
              onClick={() => props.onChangeTimbre("piano")}
            >
              Grand Piano
            </button>
            <button
              type="button"
              class={`segmented-item ${props.timbre === "pad" ? "segmented-item-active" : ""}`}
              aria-pressed={props.timbre === "pad"}
              onClick={() => props.onChangeTimbre("pad")}
            >
              Warm Pad
            </button>
          </fieldset>
        </div>

        <div class="setting-group">
          <span class="setting-label">Count-in</span>
          <fieldset class="segmented-track" aria-label="Count-in">
            <button
              type="button"
              class={`segmented-item ${props.countInEnabled ? "segmented-item-active" : ""}`}
              aria-pressed={props.countInEnabled}
              onClick={() => props.onToggleCountIn(true)}
            >
              On
            </button>
            <button
              type="button"
              class={`segmented-item ${!props.countInEnabled ? "segmented-item-active" : ""}`}
              aria-pressed={!props.countInEnabled}
              onClick={() => props.onToggleCountIn(false)}
            >
              Off
            </button>
          </fieldset>
        </div>

        <div class="setting-group">
          <span class="setting-label">Loop Entire Song</span>
          <fieldset class="segmented-track" aria-label="Loop entire song">
            <button
              type="button"
              class={`segmented-item ${!props.loopSong ? "segmented-item-active" : ""}`}
              aria-pressed={!props.loopSong}
              data-testid="loop-song-off"
              onClick={() => props.onToggleLoopSong(false)}
            >
              Off
            </button>
            <button
              type="button"
              class={`segmented-item ${props.loopSong ? "segmented-item-active" : ""}`}
              aria-pressed={props.loopSong}
              data-testid="loop-song-on"
              onClick={() => props.onToggleLoopSong(true)}
            >
              On
            </button>
          </fieldset>
        </div>

        <div class="setting-group">
          <span class="setting-label">Pitch Guide Range</span>
          <fieldset class="segmented-track" aria-label="Zoom">
            <button
              type="button"
              class={`segmented-item ${props.zoomMode === "my-part" ? "segmented-item-active" : ""}`}
              aria-pressed={props.zoomMode === "my-part"}
              onClick={() => props.onChangeZoom("my-part")}
            >
              My Part
            </button>
            <button
              type="button"
              class={`segmented-item ${props.zoomMode === "full-satb" ? "segmented-item-active" : ""}`}
              aria-pressed={props.zoomMode === "full-satb"}
              onClick={() => props.onChangeZoom("full-satb")}
            >
              All Four Parts
            </button>
          </fieldset>
        </div>

        {(props.micDevices.length > 0 || props.activeMicLabel) && (
          <div class="setting-group">
            <div class="setting-label-row">
              <span class="setting-label">Microphone Input</span>
              <span
                class="mic-level-meter"
                aria-hidden="true"
                title={props.micEnabled ? "Live microphone input level" : "Microphone off"}
              >
                <span
                  class="mic-level-meter-fill"
                  style={{
                    width: `${Math.round(Math.max(0, Math.min(1, props.micInputLevel)) * 100)}%`,
                  }}
                />
              </span>
            </div>
            {props.micDevices.length > 0 ? (
              <select
                class="mic-device-select"
                aria-label="Microphone Input"
                data-testid="mic-device-select"
                value={props.selectedMicDeviceId ?? ""}
                onChange={(e) => {
                  const val = (e.target as HTMLSelectElement).value;
                  props.onSelectMicDevice(val || null);
                }}
              >
                <option value="">
                  {props.activeMicLabel
                    ? `System Default (${props.activeMicLabel})`
                    : "System Default"}
                </option>
                {props.micDevices.map((dev) => (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {dev.label}
                  </option>
                ))}
              </select>
            ) : (
              <span class="mic-device-readonly">{props.activeMicLabel}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
