import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  getPartNotes,
  type PartName,
  type PitchSample,
  type RecapSummary,
  type ServiceSet,
  type SongScore,
  type SongSummary,
} from "../../shared/baml.js";
import type {
  AccompanimentReference,
  LoopRange,
  PitchFrame,
  PitchZoomMode,
  PlaybackSnapshot,
  PlaybackTransportStatus,
  ScaffoldMode,
  TimbreId,
  VoiceToggleMap,
} from "../../shared/player-contracts.js";
import {
  classifyPitchZone,
  effectiveMusicalBpm,
  effectiveScoreUnitsPerMin,
  hzToMidiFloat,
  midiToHz,
  midiToNoteName,
  octaveEquivalentCents,
} from "../../shared/player-contracts.js";
import { findAmenCodaStartBeat, findPhraseIndexAtBeat, WebAudioEngine } from "../audio/engine.js";
import { CaptureClock, scoreTime } from "../pitch/clock.js";
import { type PitchTrackerDiagnostics, WorkletPitchTracker } from "../pitch/tracker.js";
import {
  NOW_LINE_RATIO,
  OVERLAY_HALF_WIDTH,
  PitchRollRenderer,
  type PitchRollRenderState,
} from "../stage/renderer.js";
import { computeRunInsights, type NextStepSuggestion, type RunContext } from "../state/insights.js";
import {
  type ClientSession,
  type ClientSessionSnapshot,
  type RecapSummaryWithInsights,
  scoreSamplesLocally,
} from "../state/session.js";
import { getPartColors } from "../theme/palettes.js";
import { type DesignStyleSpec, toggleDesignTone } from "../theme/styles.js";
import { type AuraReactiveState, createInitialAuraReactiveState } from "./AcousticAura.js";
import { RecapSheet } from "./RecapSheet.js";
import { type MicDeviceOption, SettingsPopover } from "./SettingsPopover.js";
import { createBeatSignal, SheetMusicStage } from "./SheetMusicView.js";
import { SongPickerModal } from "./SongPickerModal.js";
import {
  GITHUB_REPO_URL,
  IconBack,
  IconChevronDown,
  IconGitHub,
  IconLoop,
  IconMetronome,
  IconMic,
  IconMoon,
  IconPause,
  IconPitchWave,
  IconPlay,
  IconRestart,
  IconSettings,
  IconSheetMusic,
  IconSplitView,
  IconSun,
  IconTuningFork,
  VoiceIcon,
  type VoiceIconMood,
} from "./VoiceIcons.js";

export type StageViewMode = "split" | "sheet" | "pitch";
export type MicStatusState = "requesting" | "listening" | "off" | "blocked" | "unavailable";

export interface StageViewProps {
  slug: string;
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  designStyle: DesignStyleSpec;
  serviceSet: ServiceSet | null;
  allSongs: SongSummary[];
  auraReactiveRef?: { current: AuraReactiveState };
  onBack: () => void;
  onSwitchSong: (slug: string) => void;
  onRunCompleted?: (part: PartName) => void;
}

export interface ChoirDioTestHook {
  emitPitchFrame: (
    frame: Partial<PitchFrame> & { detectedHz?: number | null },
  ) => PitchFrame | null;
  simulateRunEnd: (samples?: PitchSample[]) => Promise<RecapSummary | null>;
  seekBeat: (beat: number) => void;
  getState: () => {
    slug: string;
    currentBeat: number;
    status: PlaybackTransportStatus;
    myPart: PartName;
    scaffoldMode: ScaffoldMode;
    activeVerseNumber: number;
    activePhraseIndex: number;
    loop: LoopRange | null;
    loopSong: boolean;
    timbre: TimbreId;
    tempoScale: number;
    effectiveBpm: number;
    countInEnabled: boolean;
    zoomMode: PitchZoomMode;
    micEnabled: boolean;
    micState: MicStatusState;
    micDiagnostics?: PitchTrackerDiagnostics;
    viewMode: StageViewMode;
    traceCount: number;
    recapOpen: boolean;
    bleedHintVisible: boolean;
  };
}

declare global {
  interface Window {
    __choirDioTest?: ChoirDioTestHook;
  }
}

const IDLE_TICK_MS = 50;

const ALL_AUDIBLE: VoiceToggleMap = {
  Soprano: true,
  Alto: true,
  Tenor: true,
  Bass: true,
};

const AUDIO_MIX_OPTIONS: readonly { id: ScaffoldMode; label: string }[] = [
  { id: "solo", label: "Only My Part" },
  { id: "lead", label: "Mostly My Part" },
  { id: "blend", label: "All Equal" },
  { id: "off", label: "Other Parts" },
];

const VIEW_MODE_OPTIONS: readonly { id: StageViewMode; label: string }[] = [
  { id: "split", label: "Side by Side" },
  { id: "sheet", label: "Sheet Music" },
  { id: "pitch", label: "Pitch Guide" },
];

function renderViewModeIcon(id: StageViewMode) {
  switch (id) {
    case "split":
      return <IconSplitView size={15} />;
    case "sheet":
      return <IconSheetMusic size={15} />;
    case "pitch":
      return <IconPitchWave size={15} />;
  }
}

function resolveStagePhraseIndex(score: SongScore | null, beat: number): number {
  if (!score || score.phrases.length === 0) return 0;
  return findPhraseIndexAtBeat(score, beat) ?? score.phrases[score.phrases.length - 1]?.index ?? 0;
}

function findMeasureLabelAtBeat(score: SongScore | null, beat: number): string {
  if (!score) return `Beat ${(beat + 1).toFixed(1)}`;
  const pickup = Math.max(0, score.pickup_beats);
  if (pickup > 0 && beat < pickup) {
    return `Pickup · Beat ${(beat + 1).toFixed(1)}`;
  }
  const bpm = Math.max(1, score.beats_per_measure);
  const measureIdx = Math.floor((beat - pickup) / bpm) + 1;
  const beatInMeasure = (((beat - pickup) % bpm) + bpm) % bpm;
  return `Bar ${measureIdx} · Beat ${(beatInMeasure + 1).toFixed(1)}`;
}

function findTargetNoteAtBeat(
  score: SongScore,
  part: PartName,
  beat: number,
): { midi: number; phraseIndex: number; msSinceOnset: number } | null {
  const notes = getPartNotes(score, part);
  for (const n of notes) {
    if (beat >= n.start_beat && beat < n.start_beat + n.duration_beat) {
      const unitsPerMin = Math.max(1, effectiveScoreUnitsPerMin(score, 1));
      const msSinceOnset = ((beat - n.start_beat) * 60000) / unitsPerMin;
      return {
        midi: n.midi,
        phraseIndex: n.phrase_index,
        msSinceOnset,
      };
    }
  }
  const upcoming = notes.find((n) => n.start_beat >= beat);
  const fallback = upcoming ?? notes[0];
  return fallback
    ? { midi: fallback.midi, phraseIndex: fallback.phrase_index, msSinceOnset: 150 }
    : null;
}

function buildSyntheticSamplesForScore(score: SongScore, part: PartName): PitchSample[] {
  const notes = getPartNotes(score, part);
  const samples: PitchSample[] = [];
  for (const phrase of score.phrases) {
    const phraseNote = notes.find((n) => n.phrase_index === phrase.index) ?? notes[0];
    if (!phraseNote) continue;
    const isWeakPhrase = phrase.index === Math.min(1, score.phrases.length - 1);
    for (let k = 0; k < 4; k++) {
      const centsOffset = isWeakPhrase && k < 3 ? 65 : 8;
      const detectedHz = midiToHz(phraseNote.midi + centsOffset / 100);
      samples.push({
        beat: phrase.start_beat + k * 0.5,
        midi_target: phraseNote.midi,
        detected_hz: detectedHz,
        confidence: 0.94,
        phrase_index: phrase.index,
        ms_since_note_onset: 160,
        is_bleed_uncertain: false,
      });
    }
  }
  return samples;
}

function classifyMicError(err: unknown): MicStatusState {
  const msg =
    err instanceof Error ? `${err.name} ${err.message}`.toLowerCase() : String(err).toLowerCase();
  if (
    msg.includes("notallowed") ||
    msg.includes("permission") ||
    msg.includes("denied") ||
    msg.includes("security")
  ) {
    return "blocked";
  }
  return "unavailable";
}

export function StageView(props: StageViewProps) {
  const { slug, session, snapshot, designStyle, serviceSet, allSongs } = props;
  const palette = designStyle.palette;

  const [score, setScore] = useState<SongScore | null>(
    () => session.getCachedSong(slug)?.score ?? null,
  );
  const [loading, setLoading] = useState(!score);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<PlaybackTransportStatus>("stopped");
  // Playhead beat for the sheet view & pitch-cue label, kept out of Stage state so playback
  // doesn't re-render this whole view ~12x/s.
  const beatSignalRef = useRef(createBeatSignal());
  const [startingNoteName, setStartingNoteName] = useState<string | null>(null);
  const [myPart, setMyPart] = useState<PartName>(snapshot.preferredPart);
  const [scaffoldMode, setScaffoldMode] = useState<ScaffoldMode>(snapshot.prefs.scaffoldMode);
  const [timbre, setTimbre] = useState<TimbreId>(snapshot.prefs.timbre);
  const [tempoScale, setTempoScale] = useState<number>(() => session.getSongTempoScale(slug));
  const [countInEnabled, setCountInEnabled] = useState<boolean>(snapshot.prefs.countInEnabled);
  const [zoomMode, setZoomMode] = useState<PitchZoomMode>(snapshot.prefs.zoomMode);
  const [viewMode, setViewMode] = useState<StageViewMode>(snapshot.prefs.viewMode);
  const [activeVerseNumber, setActiveVerseNumber] = useState(1);
  const [activePhraseIndex, setActivePhraseIndex] = useState(0);
  const [loop, setLoop] = useState<LoopRange | null>(null);
  const [loopSong, setLoopSong] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micState, setMicState] = useState<MicStatusState>("off");
  const [micBlockedDismissed, setMicBlockedDismissed] = useState(false);
  const [silentMicLabel, setSilentMicLabel] = useState<string | null>(null);
  const [silentMicActive, setSilentMicActive] = useState(false);
  const [silentMicDismissed, setSilentMicDismissed] = useState(false);
  const [micDevices, setMicDevices] = useState<MicDeviceOption[]>([]);
  const [selectedMicDeviceId, setSelectedMicDeviceId] = useState<string | null>(null);
  const [activeMicLabel, setActiveMicLabel] = useState<string | null>(null);
  const [micInputLevel, setMicInputLevel] = useState(0);
  const [bleedRecommended, setBleedRecommended] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [songPickerOpen, setSongPickerOpen] = useState(false);
  const [pitchCueActive, setPitchCueActive] = useState(false);
  const [recap, setRecap] = useState<RecapSummaryWithInsights | null>(null);
  const [scrubLabel, setScrubLabel] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [companionMood, setCompanionMood] = useState<VoiceIconMood>("idle");

  const fallbackAuraRef = useRef(createInitialAuraReactiveState());
  const auraReactiveRef = props.auraReactiveRef ?? fallbackAuraRef;
  const pitchCueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statusToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showStatusToast = useCallback((message: string | null, durationMs = 2400) => {
    if (statusToastTimerRef.current) {
      clearTimeout(statusToastTimerRef.current);
      statusToastTimerRef.current = null;
    }
    setStatusToast(message);
    if (message && durationMs > 0) {
      statusToastTimerRef.current = setTimeout(() => {
        statusToastTimerRef.current = null;
        setStatusToast(null);
      }, durationMs);
    }
  }, []);
  const reducedMotionRef = useRef(
    typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const pitchLiveRef = useRef<{
    zone: PitchFrame["zone"] | null;
    bleedUncertain: boolean;
    lastFrameAtSec: number;
    streakStartSec: number;
    inPocketHoldUntilSec: number;
    radiantUntilSec: number;
    mood: VoiceIconMood;
    pendingMood: VoiceIconMood;
    pendingSinceSec: number;
  }>({
    zone: null,
    bleedUncertain: false,
    lastFrameAtSec: 0,
    streakStartSec: 0,
    inPocketHoldUntilSec: 0,
    radiantUntilSec: 0,
    mood: "idle",
    pendingMood: "idle",
    pendingSinceSec: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const stripRef = useRef<HTMLCanvasElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const wakeTickRef = useRef<() => void>(() => {});
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<PitchRollRenderer | null>(null);
  const audioEngineRef = useRef<WebAudioEngine | null>(null);
  const pitchTrackerRef = useRef<WorkletPitchTracker | null>(null);
  const simulatedSamplesRef = useRef<PitchSample[]>([]);
  const scoreRef = useRef<SongScore | null>(score);
  const micManuallyDisabledRef = useRef(false);
  const micPromptDeclinedRef = useRef(false);
  const micAutoAttemptedRef = useRef(false);
  const micRequestInflightRef = useRef<Promise<boolean> | null>(null);

  const snapScratchRef = useRef<PlaybackSnapshot>({
    status: "stopped",
    beat: 0,
    countInBeatsRemaining: 0,
    contextTimeSec: 0,
    verseNumber: 1,
  });
  const accScratchRef = useRef<AccompanimentReference>({
    activeMidis: [],
    accompanimentGain: 0,
    myPartMidi: null,
    phraseIndex: null,
    msSinceNoteOnset: 0,
  });
  const renderStateRef = useRef<PitchRollRenderState>({
    currentBeat: 0,
    myPart,
    zoomMode,
    audibleParts: ALL_AUDIBLE,
    activeVerseNumber,
    activePhraseIndex,
    loop,
    loopSong,
    countInBeatsRemaining: 0,
    isPlaying: false,
    isScrubbing: false,
    palette,
    canvasTheme: designStyle.canvasTheme,
    nowTimeSec: 0,
    livePitchZone: null,
    inPocketStreakSec: 0,
    micActive: false,
    reducedMotion: reducedMotionRef.current,
  });

  const nextSundaySong = useMemo(() => {
    if (!serviceSet || serviceSet.songs.length === 0) return null;
    const ordered = [...serviceSet.songs].sort((a, b) => a.sort_order - b.sort_order);
    const idx = ordered.findIndex((s) => s.song_slug === slug);
    if (idx === -1 || idx + 1 >= ordered.length) return null;
    return ordered[idx + 1] ?? null;
  }, [serviceSet, slug]);

  const liveRefs = useRef({
    slug,
    myPart,
    scaffoldMode,
    activeVerseNumber,
    activePhraseIndex,
    loop,
    loopSong,
    timbre,
    tempoScale,
    countInEnabled,
    zoomMode,
    micEnabled,
    micState,
    viewMode,
    palette,
    designStyle,
    recapOpen: false,
    bleedHintVisible: false,
    serviceSlug: serviceSet?.slug ?? null,
    nextSundaySong,
    onRunCompleted: props.onRunCompleted,
  });

  liveRefs.current = {
    slug,
    myPart,
    scaffoldMode,
    activeVerseNumber,
    activePhraseIndex,
    loop,
    loopSong,
    timbre,
    tempoScale,
    countInEnabled,
    zoomMode,
    micEnabled,
    micState,
    viewMode,
    palette,
    designStyle,
    recapOpen: recap !== null,
    bleedHintVisible: micEnabled && bleedRecommended && !snapshot.bleedHintDismissed,
    serviceSlug: serviceSet?.slug ?? null,
    nextSundaySong,
    onRunCompleted: props.onRunCompleted,
  };

  useEffect(() => {
    setMyPart(snapshot.preferredPart);
    audioEngineRef.current?.updateConfig({ myPart: snapshot.preferredPart });
  }, [snapshot.preferredPart]);

  useEffect(() => {
    renderStateRef.current.palette = palette;
    renderStateRef.current.canvasTheme = designStyle.canvasTheme;
    rendererRef.current?.render(renderStateRef.current);
  }, [palette, designStyle]);

  const recordLivePitchSample = useCallback((frame: PitchFrame) => {
    const nowSec = typeof performance !== "undefined" ? performance.now() * 0.001 : 0;
    const live = pitchLiveRef.current;
    live.bleedUncertain = frame.isBleedUncertain;
    const isActiveVoice = frame.zone !== "uncertain" && frame.centsDelta !== null;
    if (isActiveVoice) {
      live.zone = frame.zone;
      live.lastFrameAtSec = nowSec;
      if (frame.zone === "in-pocket") {
        if (live.streakStartSec === 0) live.streakStartSec = nowSec;
        live.inPocketHoldUntilSec = nowSec + 0.45;
      } else {
        live.streakStartSec = 0;
      }
    } else {
      live.zone = null;
      live.streakStartSec = 0;
      // Unvoiced/silent frames leave the mood to the Stage tick's 0.65s settle; they used to latch
      // "singing", keeping the companion breathing forever on a silent paused stage.
      return;
    }

    // Hold "radiant" companion celebration calmly for ~1.4s without twitching back early.
    if (nowSec < live.radiantUntilSec) {
      return;
    }

    let nextMood: VoiceIconMood = "singing";
    if (frame.zone === "in-pocket") {
      nextMood = "in-pocket";
    } else if (frame.zone === "drift" || frame.zone === "off-pitch") {
      const sharp = (frame.centsDelta ?? 0) > 0;
      nextMood = sharp ? "sharp" : "flat";
    }

    // Hold "in-pocket" calmly for ~450ms instead of twitching on brief drift or vibrato edges.
    if (
      live.mood === "in-pocket" &&
      nextMood !== "in-pocket" &&
      nowSec < live.inPocketHoldUntilSec
    ) {
      return;
    }

    // 130ms companion mood hysteresis keeps visual feedback calm instead of flickering on vibrato edges.
    if (nextMood === live.mood) {
      live.pendingMood = nextMood;
      live.pendingSinceSec = 0;
      return;
    }
    if (nextMood !== live.pendingMood) {
      live.pendingMood = nextMood;
      live.pendingSinceSec = nowSec;
      return;
    }
    if (nowSec - live.pendingSinceSec >= 0.13 || live.mood === "idle" || live.mood === "radiant") {
      live.mood = nextMood;
      live.pendingSinceSec = 0;
      setCompanionMood(nextMood);
    }
  }, []);

  const celebrateGoldenPhrase = useCallback(
    (phraseIdx: number) => {
      const renderer = rendererRef.current;
      if (!renderer || phraseIdx < 0 || !liveRefs.current.micEnabled) return;
      if (renderer.isPhraseGolden(phraseIdx)) return;
      if (renderer.getPhraseHitRatio(phraseIdx, liveRefs.current.myPart) < 0.85) return;

      renderer.markPhraseGolden(phraseIdx);

      // Soft AcousticAura caustic ripple near bottom-left companion position (no audio/haptics).
      const aura = auraReactiveRef.current;
      aura.touchX = 0.12;
      aura.touchY = 0.14;
      aura.touchPulse = 0.65;

      const nowSec = typeof performance !== "undefined" ? performance.now() * 0.001 : 0;
      const live = pitchLiveRef.current;
      live.radiantUntilSec = nowSec + 1.4;
      live.mood = "radiant";
      live.pendingMood = "radiant";
      live.pendingSinceSec = 0;
      setCompanionMood("radiant");
    },
    [auraReactiveRef],
  );

  const refreshAudioInputs = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs: MicDeviceOption[] = [];
      let unnamedIdx = 1;
      for (const d of devices) {
        if (d.kind !== "audioinput" || !d.deviceId || d.deviceId === "default") continue;
        inputs.push({
          deviceId: d.deviceId,
          label: d.label?.trim() || `Microphone ${unnamedIdx++}`,
        });
      }
      setMicDevices(inputs);
    } catch {
      // Ignore enumerateDevices failures in restricted environments.
    }
  }, []);

  const requestMicrophoneStart = useCallback(
    async (fromUserGesture: boolean, overrideDeviceId?: string | null): Promise<boolean> => {
      const tracker = pitchTrackerRef.current;
      const engine = audioEngineRef.current;
      if (!tracker || !engine) return false;
      const switchingDevice = overrideDeviceId !== undefined;
      if (!switchingDevice && micRequestInflightRef.current) return micRequestInflightRef.current;
      if (tracker.isActive && !switchingDevice) {
        if (fromUserGesture) await tracker.ensureContextRunning();
        setMicEnabled(true);
        setMicState("listening");
        return true;
      }

      const ctx =
        typeof navigator !== "undefined" &&
        typeof navigator.mediaDevices?.getUserMedia === "function"
          ? engine.ensureContext()
          : null;
      if (!ctx) {
        setMicEnabled(false);
        setMicState("unavailable");
        if (fromUserGesture) showStatusToast("Microphone unavailable.", 3000);
        return false;
      }

      // Unlock Safari/WebKit AudioContext synchronously inside the click gesture BEFORE
      // awaiting getUserMedia (whose permission prompt expires the gesture token).
      if (fromUserGesture && ctx.state !== "running") void ctx.resume().catch(() => undefined);

      setMicState("requesting");
      const run = tracker
        .start(ctx, engine.getLoopbackStream(), {
          allowSuspended: !fromUserGesture,
          deviceId: switchingDevice ? overrideDeviceId : undefined,
        })
        .then(() => {
          setActiveMicLabel(tracker.getActiveDeviceInfo().label);
          if (switchingDevice) setSelectedMicDeviceId(overrideDeviceId ?? null);
          micManuallyDisabledRef.current = false;
          micPromptDeclinedRef.current = false;
          setMicBlockedDismissed(false);
          setSilentMicActive(false);
          setSilentMicDismissed(false);
          setMicEnabled(true);
          setMicState("listening");
          showStatusToast(null);
          void refreshAudioInputs();
          return true;
        })
        .catch((err) => {
          const classified = classifyMicError(err);
          const nextState: MicStatusState =
            !fromUserGesture && classified === "blocked" ? "off" : classified;
          setMicEnabled(false);
          setMicState(nextState);
          if (fromUserGesture) {
            if (nextState === "blocked") micPromptDeclinedRef.current = true;
            showStatusToast(
              nextState === "blocked"
                ? "Microphone permission declined in browser settings."
                : "Microphone unavailable.",
              3200,
            );
          }
          return false;
        });

      if (!switchingDevice) {
        micRequestInflightRef.current = run;
        void run.finally(() => {
          if (micRequestInflightRef.current === run) micRequestInflightRef.current = null;
        });
      }
      return run;
    },
    [refreshAudioInputs, showStatusToast],
  );

  const finishRun = useCallback(
    async (
      forceMicOn: boolean,
      overrideSamples?: PitchSample[],
    ): Promise<RecapSummaryWithInsights | null> => {
      const currentScore = scoreRef.current;
      if (!currentScore || currentScore.slug !== liveRefs.current.slug) return null;

      const part = liveRefs.current.myPart;
      const tracker = pitchTrackerRef.current;
      const rawTracked = tracker?.getRecordedSamples() ?? [];
      // Live samples already carry the compensated beat and chosen transition target.
      // A retrospective best-score time shift would assign a different note in recap.
      const recorded =
        overrideSamples ??
        (simulatedSamplesRef.current.length > 0 ? simulatedSamplesRef.current : rawTracked);

      const useMic = forceMicOn || (liveRefs.current.micEnabled && recorded.length > 0);
      const phraseScores = useMic ? scoreSamplesLocally(recorded, currentScore.phrases) : [];

      let totalVoiced = 0;
      let totalInPocket = 0;
      for (const ps of phraseScores) {
        totalVoiced += ps.voiced_frames;
        totalInPocket += ps.in_pocket_frames;
      }
      const accuracyPct =
        totalVoiced > 0 ? Math.round((totalInPocket / totalVoiced) * 1000) / 10 : 0;

      const previousBestPct = session.getPersonalBest(currentScore.slug, part);
      const previousMastery = session.getMastery(currentScore.slug, part);
      const nextSong = liveRefs.current.nextSundaySong;
      const runContext: RunContext = {
        scaffoldMode: liveRefs.current.scaffoldMode,
        tempoScale: liveRefs.current.tempoScale,
        isLoop: liveRefs.current.loop !== null,
        nextSundaySong: nextSong
          ? {
              song_slug: nextSong.song_slug,
              title: nextSong.song?.title ?? nextSong.song_slug,
            }
          : null,
      };

      const insights = computeRunInsights({
        score: currentScore,
        part,
        samples: recorded,
        phraseScores,
        accuracyPct,
        micEnabled: useMic,
        previousBestPct,
        previousMastery,
        context: runContext,
      });

      const summary = await session.submitRun(
        {
          song_slug: currentScore.slug,
          part,
          mic_enabled: useMic,
          accuracy_pct: null,
          phrase_scores: phraseScores,
          weakest_phrase_idx: null,
          tempo_scale: liveRefs.current.tempoScale,
        },
        currentScore.phrases,
        liveRefs.current.serviceSlug,
        insights,
      );

      if (useMic) {
        session.recordRunMastery(
          currentScore.slug,
          part,
          insights,
          runContext,
          summary.accuracy_pct,
        );
      }

      liveRefs.current.onRunCompleted?.(part);

      // Show end-of-run recap ONLY when live pitch feedback was active; mic-off runs complete silently.
      if (summary.mic_enabled && (summary.total_voiced_frames > 0 || forceMicOn)) {
        if (insights.isTruePersonalBest || insights.tierUp) {
          audioEngineRef.current?.playVictoryCadence(currentScore.key_tonic_pc, currentScore.mode);
        }
        setRecap(summary);
      }
      return summary;
    },
    [session],
  );

  // Initialize AudioEngine, PitchTracker, and PitchRollRenderer once on mount.
  useEffect(() => {
    const engine = new WebAudioEngine({
      timbre: liveRefs.current.timbre,
      tempoScale: liveRefs.current.tempoScale,
      countInEnabled: liveRefs.current.countInEnabled,
      myPart: liveRefs.current.myPart,
      scaffoldMode: liveRefs.current.scaffoldMode,
      audibleParts: ALL_AUDIBLE,
      loop: null,
      loopSong: liveRefs.current.loopSong,
      sampleBaseUrl: "/samples",
    });
    const tracker = new WorkletPitchTracker();
    audioEngineRef.current = engine;
    pitchTrackerRef.current = tracker;

    // Layered stage: the renderer's main canvas is the ink/labels layer; the pointer canvas on top
    // only takes input (no 2D context, so no extra compositor layer).
    const canvas = inkRef.current;
    if (canvas) {
      const renderer = new PitchRollRenderer(canvas, {
        onSeek: (snappedBeat) => {
          engine.seek(snappedBeat);
          beatSignalRef.current.set(snappedBeat);
          setActivePhraseIndex(resolveStagePhraseIndex(scoreRef.current, snappedBeat));
        },
        onScrubStateChange: (isScrubbing, previewBeat) => {
          renderStateRef.current.isScrubbing = isScrubbing;
          if (isScrubbing && previewBeat !== null) {
            setScrubLabel(findMeasureLabelAtBeat(scoreRef.current, previewBeat));
          } else {
            setScrubLabel(null);
          }
        },
      });
      if (overlayRef.current) renderer.setOverlay(overlayRef.current);
      if (overlayRef.current) renderer.setStrip(stripRef.current);
      renderer.setMarker(markerRef.current);
      rendererRef.current = renderer;
    }

    let rafId = 0;
    // Idle stage (paused, nothing animating): poll at IDLE_TICK_MS instead of every frame; pitch
    // frames, transport changes and pointer input wake the frame loop immediately.
    let idleTimer = 0;
    const wakeTick = () => {
      if (idleTimer === 0) return;
      window.clearTimeout(idleTimer);
      idleTimer = 0;
      rafId = window.requestAnimationFrame(tick);
    };
    wakeTickRef.current = wakeTick;
    let lastPhrase = -1;
    let lastVerse = -1;
    let lastStatus: PlaybackTransportStatus = "stopped";
    let lastUiBeat = -999;
    let prevTickBeat = -1;

    // Shared idempotent verse-advance handler called BEFORE pushPitchFrame and inside tick()
    // so 10.7ms worklet frames never race ahead of 16ms rAF ticks and wipe hit progress prematurely.
    const processVerseAdvanceIfNeeded = (snap: PlaybackSnapshot): boolean => {
      if (snap.verseNumber === undefined || snap.verseNumber === lastVerse) {
        return false;
      }
      const prevVerse = lastVerse;
      lastVerse = snap.verseNumber;
      setActiveVerseNumber(snap.verseNumber);
      const isNaturalForwardAdvance =
        prevVerse !== -1 && snap.verseNumber > prevVerse && snap.status === "playing";
      if (isNaturalForwardAdvance) {
        if (liveRefs.current.micEnabled && lastPhrase >= 0) {
          celebrateGoldenPhrase(lastPhrase);
        }
        rendererRef.current?.resetGoldenPhrases();
        const currentScore = scoreRef.current;
        const prevEndBeat = currentScore ? findAmenCodaStartBeat(currentScore) : 0;
        rendererRef.current?.handleVerseWrap(prevEndBeat);
      }
      return isNaturalForwardAdvance;
    };

    const captureClock = new CaptureClock();
    const observed = { ...snapScratchRef.current };
    const current = { ...observed };
    const accScratch = accScratchRef.current;
    tracker.resolveTarget = (center, captureNow) => {
      const snap = engine.getPlaybackSnapshot(current);
      const playing = snap.status === "playing";
      // Worklet and analyser both report window centers. Retain the existing 45 ms
      // capture/smoothing allowance once, with no second analysis-window correction.
      const mapped = tracker.usesDedicatedContext
        ? captureClock.map(center, captureNow, snap.contextTimeSec)
        : center;
      const time = scoreTime(mapped, engine.outputLatencySec);
      if (playing && (time < engine.playbackAnchorSec || snap.contextTimeSec - mapped > 0.3))
        return false;
      const at = playing ? engine.getPlaybackSnapshot(observed, time) : snap;
      // Do not paint late ink from a completed verse over its successor.
      if (at.status !== snap.status || at.verseNumber !== snap.verseNumber) return false;
      const ref = engine.getActiveAccompaniment(at.beat, accScratch);
      if (!playing) {
        ref.accompanimentGain = 0;
        ref.activeMidis.length = 0;
      }
      tracker.updateTarget(at.beat, ref, playing);
      return true;
    };
    const unsubTracker = tracker.onFrame((frame) => {
      const nowSec = performance.now() * 0.001;
      const playing = current.status === "playing";
      if (playing) processVerseAdvanceIfNeeded(current);
      rendererRef.current?.pushPitchFrame(frame, playing, nowSec);
      if (rendererRef.current?.wantsFrame()) wakeTick();
      recordLivePitchSample(frame);
      if (tracker.bleedHintRecommended) {
        setBleedRecommended(true);
      }
    });

    const unsubSilent = tracker.onSilentInputChange((silent, label) => {
      setSilentMicActive(silent);
      setSilentMicLabel(label);
      if (silent) {
        setActiveMicLabel(label);
        void refreshAudioInputs();
      }
    });

    const unsubSongEnd = engine.onSongEnd(() => {
      setStatus("stopped");
      if (liveRefs.current.micEnabled) {
        celebrateGoldenPhrase(liveRefs.current.activePhraseIndex);
      }
      void finishRun(false);
    });

    const unsubState = engine.onStateChange((partial) => {
      if (partial.status) {
        setStatus(partial.status);
      }
      wakeTick();
    });

    const snapScratch = snapScratchRef.current;
    const tick = () => {
      const snap = engine.getPlaybackSnapshot(snapScratch);
      if (snap.status !== lastStatus) {
        lastStatus = snap.status;
        setStatus(snap.status);
      }

      const isActivelyPlaying = snap.status === "playing";
      const verseAdvanced = processVerseAdvanceIfNeeded(snap);

      if (Math.abs(snap.beat - lastUiBeat) >= 0.12) {
        lastUiBeat = snap.beat;
        beatSignalRef.current.set(snap.beat);
      }

      const currentScore = scoreRef.current;
      const phraseIdx = resolveStagePhraseIndex(currentScore, snap.beat);
      if (phraseIdx !== lastPhrase) {
        const prevPhrase = lastPhrase;
        const naturalForwardStep =
          isActivelyPlaying &&
          !verseAdvanced &&
          prevPhrase >= 0 &&
          phraseIdx > prevPhrase &&
          prevTickBeat >= 0 &&
          snap.beat >= prevTickBeat &&
          snap.beat - prevTickBeat < 1.5;
        if (naturalForwardStep && liveRefs.current.micEnabled) {
          celebrateGoldenPhrase(prevPhrase);
        }
        lastPhrase = phraseIdx;
        setActivePhraseIndex(phraseIdx);
      }
      prevTickBeat = snap.beat;

      const nowSec = typeof performance !== "undefined" ? performance.now() * 0.001 : 0;
      const livePitch = pitchLiveRef.current;
      const playingNow = snap.status === "playing" || snap.status === "counting-in";
      const inRadiantWindow = nowSec < livePitch.radiantUntilSec;
      const idleMood: VoiceIconMood = playingNow ? "singing" : "idle";
      // Voice gone for 0.65s: settle the companion (silent frames no longer latch a mood).
      if (
        nowSec - livePitch.lastFrameAtSec > 0.65 &&
        (livePitch.zone !== null || livePitch.mood !== idleMood)
      ) {
        livePitch.zone = null;
        livePitch.streakStartSec = 0;
        if (!inRadiantWindow) {
          if (livePitch.mood !== idleMood) {
            livePitch.mood = idleMood;
            setCompanionMood(idleMood);
          }
        }
      } else if (!inRadiantWindow && livePitch.mood === "radiant") {
        const fallbackMood: VoiceIconMood = playingNow ? "singing" : "idle";
        livePitch.mood = fallbackMood;
        setCompanionMood(fallbackMood);
      }

      const inPocketStreakSec =
        livePitch.zone === "in-pocket" && livePitch.streakStartSec > 0
          ? Math.max(0, nowSec - livePitch.streakStartSec)
          : 0;

      const aura = auraReactiveRef.current;
      aura.energy = playingNow ? (livePitch.zone ? 0.85 : 0.42) : 0.14;
      aura.resonance =
        liveRefs.current.micEnabled && isActivelyPlaying && !livePitch.bleedUncertain
          ? Math.min(1, inPocketStreakSec / 3)
          : 0;

      const rs = renderStateRef.current;
      rs.currentBeat = snap.beat;
      rs.myPart = liveRefs.current.myPart;
      rs.zoomMode = liveRefs.current.zoomMode;
      rs.audibleParts = ALL_AUDIBLE;
      rs.activeVerseNumber = snap.verseNumber ?? liveRefs.current.activeVerseNumber;
      rs.activePhraseIndex = phraseIdx;
      rs.loop = liveRefs.current.loop;
      rs.loopSong = liveRefs.current.loopSong;
      rs.countInBeatsRemaining = snap.countInBeatsRemaining;
      rs.isPlaying = playingNow;
      rs.palette = liveRefs.current.palette;
      rs.canvasTheme = liveRefs.current.designStyle.canvasTheme;
      rs.nowTimeSec = nowSec;
      rs.livePitchZone = livePitch.zone;
      rs.inPocketStreakSec = inPocketStreakSec;
      rs.micActive = liveRefs.current.micEnabled;
      rs.reducedMotion = reducedMotionRef.current;

      const renderer = rendererRef.current;
      renderer?.render(rs);
      if (playingNow || !renderer || renderer.wantsFrame()) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        idleTimer = window.setTimeout(() => {
          idleTimer = 0;
          tick();
        }, IDLE_TICK_MS);
      }
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(idleTimer);
      wakeTickRef.current = () => {};
      if (pitchCueTimerRef.current) clearTimeout(pitchCueTimerRef.current);
      if (statusToastTimerRef.current) clearTimeout(statusToastTimerRef.current);
      unsubTracker();
      unsubSilent();
      unsubSongEnd();
      unsubState();
      void tracker.dispose();
      void engine.dispose();
      rendererRef.current = null;
      audioEngineRef.current = null;
      pitchTrackerRef.current = null;
    };
  }, [
    auraReactiveRef,
    celebrateGoldenPhrase,
    finishRun,
    recordLivePitchSample,
    refreshAudioInputs,
  ]);

  // Silently attach the microphone on mount ONLY when permission is practically already granted
  // (Permissions API "granted" or labeled audioinput from enumerateDevices). Avoids Safari prompts
  // on passive page refresh; Play / Pitch Cue / Mic prompt cleanly inside a user gesture.
  useEffect(() => {
    if (micAutoAttemptedRef.current || micManuallyDisabledRef.current) return;
    micAutoAttemptedRef.current = true;
    let cancelled = false;
    void (async () => {
      if (typeof navigator === "undefined") return;
      let granted = false;
      try {
        const state = (
          await navigator.permissions?.query?.({ name: "microphone" as PermissionName })
        )?.state;
        if (state === "denied") return;
        granted = state === "granted";
      } catch {
        // Permissions API may reject "microphone" on older WebKit.
      }
      if (!granted) {
        try {
          const list = await navigator.mediaDevices?.enumerateDevices?.();
          granted = Boolean(
            list?.some((d) => d.kind === "audioinput" && d.label.trim().length > 0),
          );
        } catch {
          // Ignore enumerateDevices errors.
        }
      }
      if (!cancelled && !micManuallyDisabledRef.current && granted) {
        await requestMicrophoneStart(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [requestMicrophoneStart]);

  // Wake a suspended AudioContext on the first user gesture so live vocal tuning starts immediately.
  useEffect(() => {
    if (!micEnabled) return;
    const wake = (event: Event) => {
      // Let the mic toggle button itself distinguish waking a suspended context vs turning mic off.
      const target = event.target as Element | null;
      if (target?.closest?.("[data-testid='mic-toggle-btn']")) return;
      void pitchTrackerRef.current?.ensureContextRunning();
    };
    document.addEventListener("pointerdown", wake, { passive: true });
    document.addEventListener("keydown", wake, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", wake);
      document.removeEventListener("keydown", wake);
    };
  }, [micEnabled]);

  // Keep mic device list & live input level bar fresh while Settings popover is open.
  useEffect(() => {
    if (!settingsOpen) {
      setMicInputLevel(0);
      return;
    }
    void refreshAudioInputs();
    const timer = setInterval(() => {
      const diag = pitchTrackerRef.current?.getDiagnostics();
      if (!diag?.active) {
        setMicInputLevel(0);
        return;
      }
      const rms = diag.latestRms;
      setMicInputLevel(rms > 0.0015 ? Math.max(0, Math.min(1, (rms / 0.12) ** 0.65)) : 0);
      if (diag.deviceLabel) {
        setActiveMicLabel(diag.deviceLabel);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [settingsOpen, refreshAudioInputs]);

  // Keep mobile screens awake during active rehearsal playback.
  useEffect(() => {
    const active = status === "playing" || status === "counting-in";
    if (!active) return;
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;

    let released = false;
    let sentinel: WakeLockSentinel | null = null;
    const acquire = () => {
      const api = (
        navigator as Navigator & {
          wakeLock?: { request(type: "screen"): Promise<WakeLockSentinel> };
        }
      ).wakeLock;
      if (!api || document.visibilityState !== "visible") return;
      void api
        .request("screen")
        .then((next) => {
          if (released) {
            void next.release().catch(() => undefined);
          } else {
            sentinel = next;
          }
        })
        .catch(() => undefined);
    };

    acquire();
    const onVisibility = () => {
      if (document.visibilityState === "visible") acquire();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisibility);
      if (sentinel) {
        void sentinel.release().catch(() => undefined);
      }
    };
  }, [status]);

  // Resize canvas crisply whenever container size, DPR, or split/pitch view mode changes.
  useEffect(() => {
    if (viewMode === "sheet") return;
    const wrap = canvasWrapRef.current;
    const renderer = rendererRef.current;
    if (!wrap || !renderer) return;

    const applySize = () => {
      const rect = wrap.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        renderer.resize(rect.width, rect.height, window.devicePixelRatio || 1);
        renderer.render(renderStateRef.current);
      }
    };
    applySize();

    if (typeof ResizeObserver !== "undefined") {
      const obs = new ResizeObserver(applySize);
      obs.observe(wrap);
      return () => obs.disconnect();
    }
    window.addEventListener("resize", applySize);
    return () => window.removeEventListener("resize", applySize);
  }, [score, viewMode]);

  // Load song whenever slug changes.
  useEffect(() => {
    let cancelled = false;
    const cached = session.getCachedSong(slug);
    setLoading(!cached);
    setError(null);
    setRecap(null);
    const songTempo = session.getSongTempoScale(slug);
    setTempoScale(songTempo);
    liveRefs.current.tempoScale = songTempo;
    setLoop(null);
    setLoopSong(false);
    liveRefs.current.loopSong = false;
    setStatus("stopped");
    beatSignalRef.current.set(0);
    simulatedSamplesRef.current = [];
    pitchTrackerRef.current?.clearSamples();
    rendererRef.current?.clearTrace();
    rendererRef.current?.resetGoldenPhrases();

    const applyScore = async (loaded: SongScore) => {
      if (cancelled) return;
      scoreRef.current = loaded;
      setScore(loaded);
      setActiveVerseNumber(loaded.verses[0]?.verse_number ?? 1);
      setActivePhraseIndex(0);
      rendererRef.current?.setScore(loaded);
      await audioEngineRef.current?.loadScore(loaded);
      audioEngineRef.current?.updateConfig({
        myPart: liveRefs.current.myPart,
        scaffoldMode: liveRefs.current.scaffoldMode,
        audibleParts: ALL_AUDIBLE,
        timbre: liveRefs.current.timbre,
        tempoScale: liveRefs.current.tempoScale,
        countInEnabled: liveRefs.current.countInEnabled,
        loop: null,
        loopSong: liveRefs.current.loopSong,
      });
    };

    session
      .loadSong(slug)
      .then((detail) => applyScore(detail.score))
      .catch((err) => {
        if (!cancelled && !scoreRef.current) {
          setError(err instanceof Error ? err.message : "Could not load score.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, session]);

  // Expose Playwright test hook on window.__choirDioTest
  useEffect(() => {
    window.__choirDioTest = {
      emitPitchFrame: (partial) => {
        const currentScore = scoreRef.current;
        const engine = audioEngineRef.current;
        const renderer = rendererRef.current;
        if (!currentScore || !engine || !renderer) return null;

        const snap = engine.getPlaybackSnapshot();
        const beat = partial.beat ?? snap.beat;
        const target = findTargetNoteAtBeat(currentScore, liveRefs.current.myPart, beat);
        const targetMidi = partial.targetMidi ?? target?.midi ?? 60;
        const detectedHz =
          partial.detectedHz !== undefined
            ? partial.detectedHz
            : partial.midiFloat !== undefined && partial.midiFloat !== null
              ? midiToHz(partial.midiFloat)
              : partial.centsDelta !== undefined && partial.centsDelta !== null
                ? midiToHz(targetMidi + partial.centsDelta / 100)
                : null;
        const midiFloat =
          partial.midiFloat !== undefined
            ? partial.midiFloat
            : detectedHz !== null && detectedHz > 0
              ? hzToMidiFloat(detectedHz)
              : null;
        const centsDelta =
          partial.centsDelta !== undefined
            ? partial.centsDelta
            : detectedHz !== null && detectedHz > 0
              ? octaveEquivalentCents(detectedHz, targetMidi)
              : null;
        const isBleedUncertain = Boolean(partial.isBleedUncertain);
        const zone = partial.zone ?? classifyPitchZone(centsDelta, isBleedUncertain);

        const fullFrame: PitchFrame = {
          timestampSec: partial.timestampSec ?? engine.currentTime,
          beat,
          detectedHz,
          midiFloat,
          confidence: partial.confidence ?? (detectedHz ? 0.92 : 0.1),
          rms: partial.rms ?? 0.08,
          targetMidi,
          centsDelta,
          zone,
          isOnsetGrace: partial.isOnsetGrace ?? false,
          isBleedUncertain,
          phraseIndex: partial.phraseIndex ?? target?.phraseIndex ?? 0,
        };

        renderer.pushPitchFrame(fullFrame);
        recordLivePitchSample(fullFrame);
        if (isBleedUncertain) {
          setBleedRecommended(true);
        }

        simulatedSamplesRef.current.push({
          beat: fullFrame.beat,
          midi_target: Math.round(targetMidi),
          detected_hz: fullFrame.detectedHz,
          confidence: fullFrame.confidence,
          phrase_index: fullFrame.phraseIndex ?? 0,
          ms_since_note_onset: fullFrame.isOnsetGrace ? 0 : (target?.msSinceOnset ?? 150),
          is_bleed_uncertain: fullFrame.isBleedUncertain,
        });

        const rs = renderStateRef.current;
        rs.currentBeat = beat;
        rs.nowTimeSec = typeof performance !== "undefined" ? performance.now() * 0.001 : 0;
        rs.livePitchZone = pitchLiveRef.current.zone;
        rs.canvasTheme = liveRefs.current.designStyle.canvasTheme;
        beatSignalRef.current.set(beat);
        renderer.render(rs);
        return fullFrame;
      },
      simulateRunEnd: async (samples) => {
        const currentScore = scoreRef.current;
        if (!currentScore) return null;
        audioEngineRef.current?.pause();
        const trackerSamples = pitchTrackerRef.current?.getRecordedSamples() ?? [];
        const chosen =
          samples && samples.length > 0
            ? samples
            : simulatedSamplesRef.current.length > 0
              ? simulatedSamplesRef.current
              : trackerSamples.length > 0
                ? trackerSamples
                : buildSyntheticSamplesForScore(currentScore, liveRefs.current.myPart);
        return finishRun(true, chosen);
      },
      seekBeat: (beat) => {
        audioEngineRef.current?.seek(beat);
        renderStateRef.current.currentBeat = beat;
        beatSignalRef.current.set(beat);
        rendererRef.current?.render(renderStateRef.current);
      },
      getState: () => {
        const snap = audioEngineRef.current?.getPlaybackSnapshot();
        const baseBpm = scoreRef.current?.default_bpm ?? 92;
        return {
          slug: liveRefs.current.slug,
          currentBeat: snap?.beat ?? 0,
          status: snap?.status ?? "stopped",
          myPart: liveRefs.current.myPart,
          scaffoldMode: liveRefs.current.scaffoldMode,
          activeVerseNumber: liveRefs.current.activeVerseNumber,
          activePhraseIndex: liveRefs.current.activePhraseIndex,
          loop: liveRefs.current.loop,
          loopSong: liveRefs.current.loopSong,
          timbre: liveRefs.current.timbre,
          tempoScale: liveRefs.current.tempoScale,
          effectiveBpm: Math.round(effectiveMusicalBpm(baseBpm, liveRefs.current.tempoScale)),
          countInEnabled: liveRefs.current.countInEnabled,
          zoomMode: liveRefs.current.zoomMode,
          micEnabled: liveRefs.current.micEnabled,
          micState: liveRefs.current.micState,
          micDiagnostics: pitchTrackerRef.current?.getDiagnostics(),
          viewMode: liveRefs.current.viewMode,
          traceCount: rendererRef.current?.getTraceCount() ?? 0,
          recapOpen: liveRefs.current.recapOpen,
          bleedHintVisible: liveRefs.current.bleedHintVisible,
        };
      },
    };
    return () => {
      delete window.__choirDioTest;
    };
  }, [finishRun, recordLivePitchSample]);

  const sectionPills = useMemo(() => {
    if (!score) return [];
    let lastVerseNumber = 1;
    for (const v of score.verses) {
      if (v.verse_number > lastVerseNumber) lastVerseNumber = v.verse_number;
    }
    const hideNonFinalAmen =
      score.is_strophic &&
      score.verses.length > 1 &&
      activeVerseNumber < lastVerseNumber &&
      findAmenCodaStartBeat(score) < score.total_beats - 0.1;
    const amenStart = hideNonFinalAmen ? findAmenCodaStartBeat(score) : score.total_beats;

    const pills: { label: string; startBeat: number; phraseIndex: number }[] = [];
    for (const phrase of score.phrases) {
      if (hideNonFinalAmen && phrase.start_beat >= amenStart - 1e-4) {
        continue;
      }
      const label = phrase.section_name?.trim() || `Phrase ${phrase.index + 1}`;
      const prev = pills[pills.length - 1];
      if (score.is_strophic && prev && prev.label === label) {
        continue;
      }
      pills.push({ label, startBeat: phrase.start_beat, phraseIndex: phrase.index });
    }
    return pills;
  }, [score, activeVerseNumber]);

  useEffect(() => {
    const signal = beatSignalRef.current;
    const update = (beat: number) => {
      const target = score ? findTargetNoteAtBeat(score, myPart, beat) : null;
      setStartingNoteName(target ? midiToNoteName(target.midi) : null);
    };
    update(signal.beat);
    return signal.subscribe(update);
  }, [score, myPart]);

  const ensureMicForAction = useCallback((): Promise<boolean> | undefined => {
    if (liveRefs.current.micEnabled) {
      void pitchTrackerRef.current?.ensureContextRunning();
      return undefined;
    }
    if (!micManuallyDisabledRef.current && !micPromptDeclinedRef.current) {
      return requestMicrophoneStart(true);
    }
    return undefined;
  }, [requestMicrophoneStart]);

  const handleTogglePlay = useCallback(async () => {
    const engine = audioEngineRef.current;
    const currentScore = scoreRef.current;
    if (!engine || !currentScore) return;
    const snap = engine.getPlaybackSnapshot();
    if (snap.status === "playing" || snap.status === "counting-in") {
      engine.pause();
      return;
    }
    if (snap.status === "stopped") {
      rendererRef.current?.resetGoldenPhrases();
    }
    await ensureMicForAction();
    await engine.play();
  }, [ensureMicForAction]);

  const handlePlayPitch = async () => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    const snap = engine.getPlaybackSnapshot();
    setPitchCueActive(true);
    if (pitchCueTimerRef.current) clearTimeout(pitchCueTimerRef.current);
    pitchCueTimerRef.current = setTimeout(() => setPitchCueActive(false), 1100);
    void ensureMicForAction();
    await engine.playStartingPitch(myPart, snap.beat);
  };

  const handleSeekBeat = useCallback((beat: number) => {
    const currentScore = scoreRef.current;
    let maxBeat = currentScore ? currentScore.total_beats : Number.POSITIVE_INFINITY;
    if (currentScore?.is_strophic && currentScore.verses.length > 1) {
      let lastVerseNumber = 1;
      for (const v of currentScore.verses) {
        if (v.verse_number > lastVerseNumber) lastVerseNumber = v.verse_number;
      }
      if (liveRefs.current.activeVerseNumber < lastVerseNumber) {
        const amenStart = findAmenCodaStartBeat(currentScore);
        if (amenStart < currentScore.total_beats - 0.1) {
          maxBeat = amenStart;
        }
      }
    }
    const clamped = currentScore ? Math.max(0, Math.min(maxBeat, beat)) : Math.max(0, beat);
    audioEngineRef.current?.seek(clamped);
    renderStateRef.current.currentBeat = clamped;
    beatSignalRef.current.set(clamped);
    setActivePhraseIndex(resolveStagePhraseIndex(currentScore, clamped));
    rendererRef.current?.render(renderStateRef.current);
  }, []);

  const handleRestart = useCallback(() => {
    const targetBeat = loop ? loop.startBeat : 0;
    simulatedSamplesRef.current = [];
    pitchTrackerRef.current?.clearSamples();
    rendererRef.current?.clearTrace();
    rendererRef.current?.resetGoldenPhrases();
    if (!loop) {
      const firstVerse = scoreRef.current?.verses[0]?.verse_number ?? 1;
      setActiveVerseNumber(firstVerse);
      audioEngineRef.current?.setActiveVerse(firstVerse);
    }
    handleSeekBeat(targetBeat);
  }, [handleSeekBeat, loop]);

  const handleToggleLoop = useCallback(() => {
    if (loop !== null) {
      setLoop(null);
      audioEngineRef.current?.updateConfig({ loop: null });
      return;
    }
    const currentScore = scoreRef.current;
    if (!currentScore || currentScore.phrases.length === 0) return;
    const snapBeat = audioEngineRef.current?.getPlaybackSnapshot().beat ?? 0;
    const targetIdx = resolveStagePhraseIndex(currentScore, snapBeat);
    const phrase =
      currentScore.phrases.find((p) => p.index === targetIdx) ?? currentScore.phrases[0];
    if (!phrase) return;
    const nextLoop: LoopRange = {
      startBeat: phrase.start_beat,
      endBeat: phrase.end_beat,
      phraseIndex: phrase.index,
    };
    setLoop(nextLoop);
    audioEngineRef.current?.updateConfig({ loop: nextLoop });
  }, [loop]);

  // Desktop keyboard shortcuts for rehearsal flow.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (settingsOpen || songPickerOpen || recap !== null) return;
      const targetEl = event.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (event.code === "Space") {
        // Never hijack Space when a button or link holds keyboard focus (WCAG native activation).
        if (tag === "BUTTON" || tag === "A" || targetEl?.closest("button, a, [role='button']")) {
          return;
        }
        event.preventDefault();
        void handleTogglePlay();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const currentScore = scoreRef.current;
        if (!currentScore) return;
        event.preventDefault();
        const step = event.shiftKey ? 4 : 1;
        const current = audioEngineRef.current?.getPlaybackSnapshot().beat ?? 0;
        handleSeekBeat(current + (event.key === "ArrowLeft" ? -step : step));
      } else if (event.code === "KeyR") {
        event.preventDefault();
        handleRestart();
      } else if (event.code === "KeyL") {
        event.preventDefault();
        handleToggleLoop();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleRestart,
    handleSeekBeat,
    handleToggleLoop,
    handleTogglePlay,
    recap,
    settingsOpen,
    songPickerOpen,
  ]);

  const handleJumpToPhrase = useCallback(
    (phraseIdx: number, startLoopAndPlay = false) => {
      const currentScore = scoreRef.current;
      if (!currentScore) return;
      const phrase =
        currentScore.phrases.find((p) => p.index === phraseIdx) ??
        currentScore.phrases[phraseIdx] ??
        currentScore.phrases[0];
      if (!phrase) return;
      setActivePhraseIndex(phrase.index);
      rendererRef.current?.clearTrace();

      if (startLoopAndPlay) {
        const nextLoop: LoopRange = {
          startBeat: phrase.start_beat,
          endBeat: phrase.end_beat,
          phraseIndex: phrase.index,
        };
        setLoop(nextLoop);
        setRecap(null);
        simulatedSamplesRef.current = [];
        pitchTrackerRef.current?.clearSamples();
        rendererRef.current?.resetGoldenPhrases();
        audioEngineRef.current?.updateConfig({ loop: nextLoop });
        audioEngineRef.current?.stop();
        beatSignalRef.current.set(phrase.start_beat);
        void audioEngineRef.current?.play(phrase.start_beat);
        return;
      }

      if (liveRefs.current.loop !== null) {
        const nextLoop: LoopRange = {
          startBeat: phrase.start_beat,
          endBeat: phrase.end_beat,
          phraseIndex: phrase.index,
        };
        setLoop(nextLoop);
        audioEngineRef.current?.updateConfig({ loop: nextLoop });
      }
      handleSeekBeat(phrase.start_beat);
    },
    [handleSeekBeat],
  );

  const startFreshRun = useCallback(() => {
    setRecap(null);
    setLoop(null);
    const firstVerse = scoreRef.current?.verses[0]?.verse_number ?? 1;
    setActiveVerseNumber(firstVerse);
    audioEngineRef.current?.setActiveVerse(firstVerse);
    audioEngineRef.current?.updateConfig({ loop: null });
    simulatedSamplesRef.current = [];
    pitchTrackerRef.current?.clearSamples();
    rendererRef.current?.clearTrace();
    rendererRef.current?.resetGoldenPhrases();
    beatSignalRef.current.set(0);
    void audioEngineRef.current?.play(0);
  }, []);

  const handleExecuteNextStep = useCallback(
    (step: NextStepSuggestion) => {
      switch (step.kind) {
        case "practice-phrase": {
          if (step.nextTempo !== undefined) {
            setTempoScale(step.nextTempo);
            session.setSongTempoScale(liveRefs.current.slug, step.nextTempo);
            audioEngineRef.current?.updateConfig({ tempoScale: step.nextTempo });
          }
          if (step.nextScaffold !== undefined) {
            setScaffoldMode(step.nextScaffold);
            session.updatePrefs({ scaffoldMode: step.nextScaffold });
            audioEngineRef.current?.updateConfig({ scaffoldMode: step.nextScaffold });
          }
          handleJumpToPhrase(step.phraseIndex ?? 0, true);
          return;
        }
        case "step-up-scaffold": {
          if (step.nextScaffold !== undefined) {
            setScaffoldMode(step.nextScaffold);
            session.updatePrefs({ scaffoldMode: step.nextScaffold });
            audioEngineRef.current?.updateConfig({ scaffoldMode: step.nextScaffold });
          }
          startFreshRun();
          return;
        }
        case "step-up-tempo": {
          if (step.nextTempo !== undefined) {
            setTempoScale(step.nextTempo);
            session.setSongTempoScale(liveRefs.current.slug, step.nextTempo);
            audioEngineRef.current?.updateConfig({ tempoScale: step.nextTempo });
          }
          startFreshRun();
          return;
        }
        case "next-song": {
          setRecap(null);
          const targetSlug = step.nextSongSlug ?? liveRefs.current.nextSundaySong?.song_slug;
          if (targetSlug) {
            props.onSwitchSong(targetSlug);
          }
          return;
        }
        case "sing-again": {
          startFreshRun();
          return;
        }
      }
    },
    [handleJumpToPhrase, props.onSwitchSong, session, startFreshRun],
  );

  const handleToggleMic = async () => {
    const tracker = pitchTrackerRef.current;
    if (!tracker) return;

    if (micEnabled) {
      // If AudioContext was still suspended after auto-mount, tapping Mic wakes it instead of turning it off.
      if (!tracker.isContextRunning) {
        const resumed = await tracker.ensureContextRunning();
        if (resumed) {
          setMicState("listening");
          return;
        }
      }
      micManuallyDisabledRef.current = true;
      await tracker.stop();
      rendererRef.current?.resetMarker();
      setMicEnabled(false);
      setMicState("off");
      return;
    }

    micManuallyDisabledRef.current = false;
    micPromptDeclinedRef.current = false;
    await requestMicrophoneStart(true);
  };

  const handleSelectMyPart = (part: PartName) => {
    setMyPart(part);
    simulatedSamplesRef.current = [];
    pitchTrackerRef.current?.clearSamples();
    rendererRef.current?.clearTrace();
    rendererRef.current?.resetGoldenPhrases();
    audioEngineRef.current?.updateConfig({ myPart: part });
    void session.setPreferredPart(part);
  };

  const handleSelectScaffold = (mode: ScaffoldMode) => {
    setScaffoldMode(mode);
    session.updatePrefs({ scaffoldMode: mode });
    audioEngineRef.current?.updateConfig({ scaffoldMode: mode });
  };

  const bleedBannerVisible = micEnabled && bleedRecommended && !snapshot.bleedHintDismissed;
  const blockedBannerVisible = micState === "blocked" && !micBlockedDismissed;
  const silentMicBannerVisible = micEnabled && silentMicActive && !silentMicDismissed;
  const myPartTokens = getPartColors(myPart, palette);
  const baseBpm = Math.max(1, Math.round(score?.default_bpm ?? 92));
  const effectiveBpm = Math.round(effectiveMusicalBpm(baseBpm, tempoScale));
  const tempoModified = effectiveBpm !== baseBpm;
  const isPlayingOrCounting = status === "playing" || status === "counting-in";

  const currentSongTitle =
    score?.title ??
    serviceSet?.songs.find((s) => s.song_slug === slug)?.song?.title ??
    allSongs.find((s) => s.slug === slug)?.title ??
    slug;

  const effectiveCompanionMood: VoiceIconMood =
    companionMood !== "idle" ? companionMood : isPlayingOrCounting ? "singing" : "idle";

  return (
    <main class="stage-shell" data-testid="stage-view">
      <header
        class={`stage-topbar ${status === "playing" ? "stage-topbar-dimmed" : ""}`}
        data-testid="stage-topbar"
      >
        <button
          type="button"
          class="btn btn-ghost btn-icon-round"
          aria-label="Back to songs"
          data-testid="back-home-btn"
          onClick={props.onBack}
        >
          <IconBack />
        </button>

        <img
          src="/brand/saint-pauls-cross.png"
          alt=""
          class="stage-brand-mark"
          aria-hidden="true"
        />

        <button
          type="button"
          class="song-picker-trigger"
          aria-haspopup="dialog"
          aria-expanded={songPickerOpen}
          aria-label={`Switch song, current song ${currentSongTitle}`}
          data-testid="song-switcher"
          onClick={() => setSongPickerOpen(true)}
        >
          <span class="song-picker-trigger-title">{currentSongTitle}</span>
          <IconChevronDown class="song-picker-trigger-chevron" size={16} />
        </button>

        <a
          href={GITHUB_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-ghost btn-icon-round github-repo-btn"
          aria-label="View source on GitHub"
          title="View source on GitHub"
          data-testid="github-repo-link"
        >
          <IconGitHub size={18} />
        </a>

        <button
          type="button"
          class="btn btn-ghost btn-icon-round theme-tone-btn-subtle"
          aria-label={
            designStyle.tone === "dark"
              ? "Switch to Sunlit Stained Glass light theme"
              : "Switch to Stained-Glass Caustics dark theme"
          }
          title={designStyle.tone === "dark" ? "Light theme" : "Dark theme"}
          data-testid="theme-tone-toggle"
          onClick={() => toggleDesignTone()}
        >
          {designStyle.tone === "dark" ? <IconSun size={18} /> : <IconMoon size={18} />}
        </button>

        <button
          type="button"
          class="btn btn-ghost btn-icon-round"
          aria-label="Rehearsal settings"
          data-testid="settings-trigger"
          onClick={() => setSettingsOpen(true)}
        >
          <IconSettings />
        </button>
      </header>

      {blockedBannerVisible && (
        <div class="bleed-banner" role="status" data-testid="mic-blocked-banner">
          <span>Microphone blocked in browser settings — allow access for live pitch tuning.</span>
          <button
            type="button"
            class="btn btn-ghost"
            aria-label="Dismiss microphone permission notice"
            onClick={() => setMicBlockedDismissed(true)}
          >
            ✕
          </button>
        </div>
      )}

      {silentMicBannerVisible && (
        <div class="bleed-banner" role="status" data-testid="mic-silent-banner">
          <span>
            No sound from <strong>{silentMicLabel || "current microphone"}</strong> — enable your
            browser in <strong>System Settings → Privacy &amp; Security → Microphone</strong>, then
            quit (⌘Q) and reopen it, or choose another mic.
          </span>
          <div class="bleed-banner-actions">
            <button
              type="button"
              class="btn btn-ghost bleed-banner-action"
              onClick={() => setSettingsOpen(true)}
            >
              Choose Mic
            </button>
            <button
              type="button"
              class="btn btn-ghost"
              aria-label="Dismiss silent microphone notice"
              onClick={() => setSilentMicDismissed(true)}
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {bleedBannerVisible && (
        <div class="bleed-banner" role="status" data-testid="bleed-hint-banner">
          <span>
            Speaker echo detected — try <strong>Mostly My Part</strong>,{" "}
            <strong>Other Parts</strong>, or headphones.
          </span>
          <button
            type="button"
            class="btn btn-ghost"
            aria-label="Dismiss speaker bleed hint"
            onClick={() => session.dismissBleedHint()}
          >
            ✕
          </button>
        </div>
      )}

      <section class="stage-workspace-frame" aria-label="Rehearsal stage">
        <div class="stage-section-header">
          <button
            type="button"
            class={`stage-part-chip stage-part-chip-${effectiveCompanionMood}`}
            style={{
              color: myPartTokens.main,
              background: myPartTokens.soft,
            }}
            aria-label={`Practicing ${myPart} — open settings to switch voice or verse`}
            data-testid="stage-part-badge"
            onClick={() => setSettingsOpen(true)}
          >
            <span class="voice-icon-wrap">
              <VoiceIcon
                family={designStyle.iconFamily}
                part={myPart}
                size={22}
                mood={effectiveCompanionMood}
              />
            </span>
            <span class="stage-part-chip-name">{myPart}</span>
            {score && (
              <span class="stage-part-chip-meter">
                {score.beats_per_measure}/{score.beat_unit}
              </span>
            )}
            {score?.is_strophic && score.verses.length > 1 && (
              <span class="stage-part-chip-verse" data-testid="stage-verse-badge">
                V{activeVerseNumber}
              </span>
            )}
          </button>

          <div class="stage-section-right">
            <button
              type="button"
              class={`bpm-pill ${tempoModified ? "bpm-pill-modified" : ""}`}
              data-testid="bpm-display"
              aria-label={`Tempo ${effectiveBpm} beats per minute — open settings to adjust`}
              onClick={() => setSettingsOpen(true)}
            >
              <IconMetronome size={13} />
              <span>{effectiveBpm} BPM</span>
            </button>

            <fieldset class="view-mode-group" aria-label="Stage view mode">
              {VIEW_MODE_OPTIONS.map((opt) => {
                const active = viewMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    class={`expand-pill ${active ? "expand-pill-active" : ""}`}
                    aria-pressed={active}
                    aria-label={opt.label}
                    title={opt.label}
                    data-testid={`view-mode-${opt.id}`}
                    onClick={() => {
                      setViewMode(opt.id);
                      session.updatePrefs({ viewMode: opt.id });
                    }}
                  >
                    {renderViewModeIcon(opt.id)}
                    <span class="expand-pill-label">{opt.label}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        <div class={`stage-workspace stage-workspace-${viewMode}`} data-testid="stage-workspace">
          {viewMode !== "pitch" && (
            <SheetMusicStage
              score={score}
              myPart={myPart}
              activeVerseNumber={activeVerseNumber}
              beatSignal={beatSignalRef.current}
              loop={loop}
              compactSplit={viewMode === "split"}
              palette={palette}
              onSeekBeat={handleSeekBeat}
            />
          )}

          <div
            ref={canvasWrapRef}
            class={`stage-canvas-wrap ${viewMode === "sheet" ? "stage-pane-hidden" : ""}`}
          >
            {/* Layers: scrolling score strip < ink + labels < Now line + orb < input surface. */}
            <canvas ref={stripRef} class="stage-canvas-strip" data-testid="pitch-roll-canvas" />
            <canvas ref={inkRef} class="stage-canvas-overlay" style={{ width: "100%" }} />
            <canvas
              ref={overlayRef}
              class="stage-canvas-overlay"
              style={{
                left: `calc(${NOW_LINE_RATIO * 100}% - ${OVERLAY_HALF_WIDTH}px)`,
                width: `${OVERLAY_HALF_WIDTH * 2}px`,
              }}
            />
            <span
              aria-hidden="true"
              ref={markerRef}
              class="pitch-marker"
              style={{ left: `${NOW_LINE_RATIO * 100}%` }}
            />
            <canvas
              ref={canvasRef}
              class="stage-canvas"
              aria-label="Pitch guide rehearsal stage"
              onPointerDown={(e) => {
                const target = e.currentTarget;
                target.setPointerCapture?.(e.pointerId);
                const rect = target.getBoundingClientRect();
                if (rect.width > 0 && rect.height > 0) {
                  auraReactiveRef.current.touchX = (e.clientX - rect.left) / rect.width;
                  auraReactiveRef.current.touchY = 1 - (e.clientY - rect.top) / rect.height;
                  auraReactiveRef.current.touchPulse = 0.85;
                }
                const snap = audioEngineRef.current?.getPlaybackSnapshot();
                rendererRef.current?.handlePointerDown(e.clientX, e.pointerId, snap?.beat ?? 0);
                wakeTickRef.current();
              }}
              onPointerMove={(e) => {
                rendererRef.current?.handlePointerMove(e.clientX, e.pointerId);
                wakeTickRef.current();
              }}
              onPointerUp={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                rendererRef.current?.handlePointerUp(e.clientX, e.pointerId, e.clientX - rect.left);
                wakeTickRef.current();
              }}
              onPointerCancel={(e) => {
                rendererRef.current?.handlePointerCancel(e.pointerId);
                wakeTickRef.current();
              }}
            />

            {loading && (
              <div class="scrub-chip" role="status">
                Loading score…
              </div>
            )}
            {error && (
              <div class="scrub-chip" role="alert">
                {error}
              </div>
            )}
            {scrubLabel && (
              <div class="scrub-chip" data-testid="scrub-preview">
                {scrubLabel}
              </div>
            )}
            {statusToast && (
              <div class="stage-status-toast" role="status">
                {statusToast}
              </div>
            )}
          </div>
        </div>
      </section>

      <section class="stage-dock" aria-label="Rehearsal Controls">
        <div class="dock-row dock-transport">
          <button
            type="button"
            class="btn btn-liquid expand-action-btn"
            aria-label="Restart song"
            title="Restart (R)"
            data-testid="restart-btn"
            onClick={handleRestart}
          >
            <IconRestart size={16} />
            <span class="expand-action-label">Restart</span>
          </button>

          <button
            type="button"
            class={`btn btn-liquid expand-action-btn ${pitchCueActive ? "expand-action-expanded btn-active" : ""}`}
            aria-label={
              startingNoteName
                ? `Hear starting pitch ${startingNoteName} for ${myPart}`
                : `Hear starting pitch for ${myPart}`
            }
            title={
              startingNoteName
                ? `Hear your starting pitch (${startingNoteName})`
                : "Hear your starting pitch"
            }
            data-testid="starting-pitch-btn"
            onClick={handlePlayPitch}
          >
            <IconTuningFork size={16} />
            <span class="expand-action-label">
              {startingNoteName ? `Pitch ${startingNoteName}` : "Hear Pitch"}
            </span>
          </button>

          <button
            type="button"
            class={`btn btn-liquid expand-action-btn ${loop ? "expand-action-expanded btn-brass-active" : ""}`}
            aria-pressed={loop !== null}
            aria-label={loop ? "Disable phrase loop" : "Loop current phrase"}
            title={loop ? "Exit phrase loop (L)" : "Loop current phrase (L)"}
            data-testid="phrase-loop-btn"
            onClick={handleToggleLoop}
          >
            <IconLoop size={16} />
            <span class="expand-action-label">{loop ? "Phrase Loop" : "Loop Phrase"}</span>
          </button>

          <button
            type="button"
            class={`btn btn-liquid expand-action-btn ${micEnabled ? "expand-action-expanded btn-active" : ""}`}
            aria-pressed={micEnabled}
            aria-label={micEnabled ? "Turn Off Microphone" : "Turn On Microphone"}
            title={micEnabled ? "Microphone listening" : "Enable microphone"}
            data-testid="mic-toggle-btn"
            onClick={handleToggleMic}
          >
            <span class="mic-icon-wrap">
              <IconMic size={16} />
              <span
                class={`mic-status-badge ${
                  micEnabled
                    ? "mic-dot-live"
                    : micState === "requesting"
                      ? "mic-dot-requesting"
                      : micState === "blocked"
                        ? "mic-dot-warn"
                        : "mic-dot-off"
                }`}
                aria-hidden="true"
              />
            </span>
            <span class="expand-action-label">{micEnabled ? "Mic On" : "Mic"}</span>
          </button>

          <button
            type="button"
            class={`btn btn-primary btn-play btn-liquid-play ${isPlayingOrCounting ? "btn-play-live" : ""}`}
            style={{
              background: myPartTokens.main,
              borderColor: myPartTokens.main,
              "--play-glow": myPartTokens.glow,
            }}
            data-testid="play-pause-btn"
            onClick={handleTogglePlay}
          >
            {isPlayingOrCounting ? <IconPause size={16} /> : <IconPlay size={16} />}
            <span>{isPlayingOrCounting ? "Pause" : "Play"}</span>
          </button>
        </div>

        <div class="dock-row dock-mix-row">
          <fieldset class="segmented-track segmented-track-mix" aria-label="Audio Mix">
            {AUDIO_MIX_OPTIONS.map((opt) => {
              const active = scaffoldMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  class={`segmented-item segmented-item-mix ${active ? "segmented-item-brass" : ""}`}
                  aria-pressed={active}
                  data-testid={`scaffold-${opt.id}`}
                  onClick={() => handleSelectScaffold(opt.id)}
                >
                  {opt.label}
                </button>
              );
            })}
          </fieldset>
        </div>
      </section>

      <SongPickerModal
        open={songPickerOpen}
        currentSlug={slug}
        myPart={myPart}
        session={session}
        snapshot={snapshot}
        designStyle={designStyle}
        serviceSet={serviceSet}
        allSongs={allSongs}
        onSelectSong={(nextSlug) => {
          if (nextSlug && nextSlug !== slug) {
            props.onSwitchSong(nextSlug);
          }
        }}
        onClose={() => setSongPickerOpen(false)}
      />

      <SettingsPopover
        open={settingsOpen}
        score={score}
        myPart={myPart}
        designStyle={designStyle}
        activeVerseNumber={activeVerseNumber}
        activePhraseIndex={activePhraseIndex}
        sectionPills={sectionPills}
        timbre={timbre}
        tempoScale={tempoScale}
        countInEnabled={countInEnabled}
        loopSong={loopSong}
        zoomMode={zoomMode}
        micEnabled={micEnabled}
        micDevices={micDevices}
        selectedMicDeviceId={selectedMicDeviceId}
        activeMicLabel={activeMicLabel}
        micInputLevel={micInputLevel}
        onSelectPart={handleSelectMyPart}
        onSelectVerse={(v) => {
          setActiveVerseNumber(v);
          audioEngineRef.current?.setActiveVerse(v);
        }}
        onJumpSection={(idx) => handleJumpToPhrase(idx, false)}
        onChangeTimbre={(next) => {
          setTimbre(next);
          session.updatePrefs({ timbre: next });
          audioEngineRef.current?.updateConfig({ timbre: next });
          void audioEngineRef.current?.preloadTimbre(next);
        }}
        onChangeTempo={(next) => {
          setTempoScale(next);
          session.setSongTempoScale(liveRefs.current.slug, next);
          audioEngineRef.current?.updateConfig({ tempoScale: next });
        }}
        onToggleCountIn={(next) => {
          setCountInEnabled(next);
          session.updatePrefs({ countInEnabled: next });
          audioEngineRef.current?.updateConfig({ countInEnabled: next });
        }}
        onToggleLoopSong={(next) => {
          setLoopSong(next);
          audioEngineRef.current?.updateConfig({ loopSong: next });
        }}
        onChangeZoom={(next) => {
          setZoomMode(next);
          session.updatePrefs({ zoomMode: next });
        }}
        onSelectMicDevice={(deviceId) => {
          setSelectedMicDeviceId(deviceId);
          void requestMicrophoneStart(true, deviceId);
        }}
        onClose={() => setSettingsOpen(false)}
      />

      <RecapSheet
        recap={recap}
        phrases={score?.phrases ?? []}
        palette={palette}
        iconFamily={designStyle.iconFamily}
        nextSundaySong={nextSundaySong}
        onPracticeWeakestPhrase={(idx) => handleJumpToPhrase(idx, true)}
        onPracticePhrase={(idx) => handleJumpToPhrase(idx, true)}
        onRunAgain={startFreshRun}
        onNextSundaySong={(nextSlug) => {
          setRecap(null);
          props.onSwitchSong(nextSlug);
        }}
        onExecuteNextStep={handleExecuteNextStep}
        onClose={() => setRecap(null)}
      />
    </main>
  );
}
