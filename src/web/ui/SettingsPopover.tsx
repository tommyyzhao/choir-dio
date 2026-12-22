import { useEffect } from "preact/hooks";
import type { PartName, SongScore } from "../../shared/baml.js";
import {
  clampUserBpm,
  effectiveMusicalBpm,
  type PitchZoomMode,
  SAMPLE_BASE_URL,
  type TimbreId,
} from "../../shared/player-contracts.js";
import { formatVersePreview } from "../notation/engraver.js";
import type { DesignStyleSpec } from "../theme/styles.js";
import { BpmDial } from "./BpmDial.js";
import { LiquidPartPicker } from "./LiquidPartPicker.js";
import type { StageViewMode } from "./StageView.js";

const VIEWS = [
  ["split", "Both"],
  ["sheet", "Sheet"],
  ["pitch", "Pitch"],
] as const;
const INSTRUMENTS = [
  ["piano", "Grand piano"],
  ["organ", "Church organ"],
] as const;

function Segmented<T extends string>(props: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  testIdPrefix: string;
  onSelect: (value: T) => void;
}) {
  return (
    <div class="setting-group">
      <span class="setting-label">{props.label}</span>
      <fieldset class="segmented-track" aria-label={props.label}>
        {props.options.map(([id, label]) => (
          <button
            key={id}
            type="button"
            class={`segmented-item ${props.value === id ? "segmented-item-active" : ""}`}
            aria-pressed={props.value === id}
            data-testid={`${props.testIdPrefix}-${id}`}
            onClick={() => props.onSelect(id)}
          >
            {label}
          </button>
        ))}
      </fieldset>
    </div>
  );
}

function Switch(props: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <label class="switch-row">
      {props.label}
      <input
        type="checkbox"
        role="switch"
        aria-checked={props.on}
        checked={props.on}
        onChange={(e) => props.onChange(e.currentTarget.checked)}
      />
    </label>
  );
}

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
  viewMode: StageViewMode;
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
  onChangeView: (viewMode: StageViewMode) => void;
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

  const defaultBpm = Math.max(1, Math.round(props.score?.default_bpm ?? 92));
  const currentBpm = Math.round(effectiveMusicalBpm(defaultBpm, props.tempoScale));
  const isTempoModified = currentBpm !== defaultBpm;
  const setBpm = (nextBpm: number) => {
    const clamped = Math.round(clampUserBpm(nextBpm));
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
      <div class="popover-panel" role="dialog" aria-label="Settings" data-testid="settings-popover">
        <div class="sheet-header">
          <h2 class="sheet-title">Settings</h2>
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
          <LiquidPartPicker
            selectedPart={props.myPart}
            style={props.designStyle}
            onSelect={props.onSelectPart}
            testIdPrefix="my-part"
            ariaLabel="Your voice"
            ariaLabelPrefix="Your Part "
            compact
          />
        </div>

        <Segmented
          label="View"
          options={VIEWS}
          value={props.viewMode}
          testIdPrefix="view-mode"
          onSelect={props.onChangeView}
        />

        <div class="setting-group">
          <div class="setting-label-row">
            <span class="setting-label">Tempo</span>
            {isTempoModified && (
              <button
                type="button"
                class="bpm-reset-btn"
                data-testid="bpm-reset-btn"
                onClick={() => props.onChangeTempo(1)}
              >
                Reset to {defaultBpm}
              </button>
            )}
          </div>
          <BpmDial bpm={currentBpm} defaultBpm={defaultBpm} onChangeBpm={setBpm} />
        </div>

        {showVerses && (
          <div class="setting-group">
            <span class="setting-label">Verse</span>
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
                    aria-label={`Verse ${v.verse_number}`}
                    data-testid={`verse-btn-${v.verse_number}`}
                    onClick={() => props.onSelectVerse(v.verse_number)}
                  >
                    <span class="verse-pill-num">{v.verse_number}</span>
                    {snippet && <span class="verse-pill-snippet">{snippet}</span>}
                  </button>
                );
              })}
            </fieldset>
          </div>
        )}

        {showSections && (
          <div class="setting-group">
            <span class="setting-label">Section</span>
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

        <Segmented
          label="Instrument"
          options={INSTRUMENTS}
          value={props.timbre}
          testIdPrefix="timbre"
          onSelect={props.onChangeTimbre}
        />

        <div>
          <Switch label="Count-in" on={props.countInEnabled} onChange={props.onToggleCountIn} />
          <Switch label="Repeat song" on={props.loopSong} onChange={props.onToggleLoopSong} />
          <Switch
            label="Show all voices"
            on={props.zoomMode === "full-satb"}
            onChange={(on) => props.onChangeZoom(on ? "full-satb" : "my-part")}
          />
        </div>

        {(props.micDevices.length > 0 || props.activeMicLabel) && (
          <div class="setting-group">
            <div class="setting-label-row">
              <span class="setting-label">Microphone</span>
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
                aria-label="Microphone"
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

        <a
          class="hint-text"
          href={`${SAMPLE_BASE_URL}/${props.timbre}/ATTRIBUTION.txt`}
          target="_blank"
          rel="noopener noreferrer"
        >
          Recording credits
        </a>
      </div>
    </div>
  );
}
