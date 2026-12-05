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
  hzToMidiFloat,
  midiToHz,
  midiToNoteName,
  octaveEquivalentCents,
} from "../../shared/player-contracts.js";
import { findPhraseIndexAtBeat, WebAudioEngine } from "../audio/engine.js";
import { WorkletPitchTracker } from "../pitch/tracker.js";
import { PitchRollRenderer, type PitchRollRenderState } from "../stage/renderer.js";
import {
  type ClientSession,
  type ClientSessionSnapshot,
  scoreSamplesLocally,
} from "../state/session.js";
import { getPartColors } from "../theme/palettes.js";
import { type DesignStyleSpec, toggleDesignTone } from "../theme/styles.js";
import { AcousticAura, createInitialAuraReactiveState } from "./AcousticAura.js";
import { RecapSheet } from "./RecapSheet.js";
import { SettingsPopover } from "./SettingsPopover.js";
import { SheetMusicStage } from "./SheetMusicView.js";
import { SongPickerModal } from "./SongPickerModal.js";
import {
  IconBack,
  IconChevronDown,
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
  onBack: () => void;
  onSwitchSong: (slug: string) => void;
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
    timbre: TimbreId;
    tempoScale: number;
    effectiveBpm: number;
    countInEnabled: boolean;
    zoomMode: PitchZoomMode;
    micEnabled: boolean;
    micState: MicStatusState;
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
  if (!score) return `Beat ${beat.toFixed(1)}`;
  const pickup = Math.max(0, score.pickup_beats);
  if (pickup > 0 && beat < pickup) {
    return `Pickup · Beat ${(beat + 1).toFixed(1)}`;
  }
  const bpm = Math.max(1, score.beats_per_measure);
  const measureIdx = Math.floor((beat - pickup) / bpm) + 1;
  return `Bar ${measureIdx} · Beat ${beat.toFixed(1)}`;
}

function findTargetNoteAtBeat(
  score: SongScore,
  part: PartName,
  beat: number,
): { midi: number; phraseIndex: number; msSinceOnset: number } | null {
  const notes = getPartNotes(score, part);
  for (const n of notes) {
    if (beat >= n.start_beat && beat < n.start_beat + n.duration_beat) {
      const msSinceOnset = ((beat - n.start_beat) * 60000) / Math.max(30, score.default_bpm);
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
  const [displayBeat, setDisplayBeat] = useState(0);
  const [myPart, setMyPart] = useState<PartName>(snapshot.preferredPart);
  const [scaffoldMode, setScaffoldMode] = useState<ScaffoldMode>(snapshot.prefs.scaffoldMode);
  const [timbre, setTimbre] = useState<TimbreId>(snapshot.prefs.timbre);
  const [tempoScale, setTempoScale] = useState<number>(snapshot.prefs.tempoScale);
  const [countInEnabled, setCountInEnabled] = useState<boolean>(snapshot.prefs.countInEnabled);
  const [zoomMode, setZoomMode] = useState<PitchZoomMode>(snapshot.prefs.zoomMode);
  const [viewMode, setViewMode] = useState<StageViewMode>("split");
  const [activeVerseNumber, setActiveVerseNumber] = useState(1);
  const [activePhraseIndex, setActivePhraseIndex] = useState(0);
  const [loop, setLoop] = useState<LoopRange | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micState, setMicState] = useState<MicStatusState>("requesting");
  const [micBlockedDismissed, setMicBlockedDismissed] = useState(false);
  const [bleedRecommended, setBleedRecommended] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [songPickerOpen, setSongPickerOpen] = useState(false);
  const [pitchCueActive, setPitchCueActive] = useState(false);
  const [recap, setRecap] = useState<RecapSummary | null>(null);
  const [scrubLabel, setScrubLabel] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [companionState, setCompanionState] = useState<{
    mood: VoiceIconMood;
    label: string | null;
  }>({ mood: "idle", label: null });

  const auraReactiveRef = useRef(createInitialAuraReactiveState());
  const pitchCueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pitchLiveRef = useRef<{
    zone: PitchFrame["zone"] | null;
    lastFrameAtSec: number;
    streakStartSec: number;
    mood: VoiceIconMood;
    label: string | null;
  }>({
    zone: null,
    lastFrameAtSec: 0,
    streakStartSec: 0,
    mood: "idle",
    label: null,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<PitchRollRenderer | null>(null);
  const audioEngineRef = useRef<WebAudioEngine | null>(null);
  const pitchTrackerRef = useRef<WorkletPitchTracker | null>(null);
  const simulatedSamplesRef = useRef<PitchSample[]>([]);
  const scoreRef = useRef<SongScore | null>(score);
  const micManuallyDisabledRef = useRef(false);
  const micGestureRetryNeededRef = useRef(false);
  const micAutoAttemptedRef = useRef(false);

  const snapScratchRef = useRef<PlaybackSnapshot>({
    status: "stopped",
    beat: 0,
    countInBeatsRemaining: 0,
    contextTimeSec: 0,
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
    countInBeatsRemaining: 0,
    isPlaying: false,
    isScrubbing: false,
    palette,
    canvasTheme: designStyle.canvasTheme,
    nowTimeSec: 0,
    livePitchZone: null,
    inPocketStreakSec: 0,
  });

  const liveRefs = useRef({
    slug,
    myPart,
    scaffoldMode,
    activeVerseNumber,
    activePhraseIndex,
    loop,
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
  });

  liveRefs.current = {
    slug,
    myPart,
    scaffoldMode,
    activeVerseNumber,
    activePhraseIndex,
    loop,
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
    const isActiveVoice = frame.zone !== "uncertain" && frame.centsDelta !== null;
    if (isActiveVoice) {
      live.zone = frame.zone;
      live.lastFrameAtSec = nowSec;
      if (frame.zone === "in-pocket") {
        if (live.streakStartSec === 0) live.streakStartSec = nowSec;
      } else {
        live.streakStartSec = 0;
      }
    } else {
      live.zone = null;
      live.streakStartSec = 0;
    }

    let nextMood: VoiceIconMood = "singing";
    let nextLabel: string | null = null;
    if (frame.zone === "in-pocket") {
      nextMood = "in-pocket";
      nextLabel = "In Tune";
    } else if (frame.zone === "drift" || frame.zone === "off-pitch") {
      const sharp = (frame.centsDelta ?? 0) > 0;
      nextMood = sharp ? "sharp" : "flat";
      nextLabel = sharp ? "↓" : "↑";
    }

    if (live.mood !== nextMood || live.label !== nextLabel) {
      live.mood = nextMood;
      live.label = nextLabel;
      setCompanionState({ mood: nextMood, label: nextLabel });
    }
  }, []);

  const requestMicrophoneStart = useCallback(async (fromUserGesture: boolean): Promise<boolean> => {
    const tracker = pitchTrackerRef.current;
    const engine = audioEngineRef.current;
    if (!tracker || !engine) return false;
    if (tracker.isActive) {
      setMicEnabled(true);
      setMicState("listening");
      return true;
    }

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setMicEnabled(false);
      setMicState("unavailable");
      if (fromUserGesture) {
        setStatusToast("Microphone unavailable.");
        setTimeout(() => setStatusToast(null), 3000);
      }
      return false;
    }

    setMicState("requesting");
    try {
      const ctx = engine.ensureContext();
      if (!ctx) {
        setMicEnabled(false);
        setMicState("unavailable");
        return false;
      }
      await tracker.start(ctx, engine.getLoopbackStream(), {
        allowSuspended: !fromUserGesture,
      });
      micManuallyDisabledRef.current = false;
      micGestureRetryNeededRef.current = false;
      setMicBlockedDismissed(false);
      setMicEnabled(true);
      setMicState("listening");
      setStatusToast(null);
      return true;
    } catch (err) {
      const nextState = classifyMicError(err);
      setMicEnabled(false);
      setMicState(nextState);
      if (!fromUserGesture) {
        micGestureRetryNeededRef.current = true;
      } else {
        setStatusToast(
          nextState === "blocked"
            ? "Microphone permission declined in browser settings."
            : "Microphone unavailable.",
        );
        setTimeout(() => setStatusToast(null), 3200);
      }
      return false;
    }
  }, []);

  const finishRun = useCallback(
    async (forceMicOn: boolean, overrideSamples?: PitchSample[]): Promise<RecapSummary | null> => {
      const currentScore = scoreRef.current;
      if (!currentScore) return null;

      const tracker = pitchTrackerRef.current;
      const recorded =
        overrideSamples ??
        (simulatedSamplesRef.current.length > 0
          ? simulatedSamplesRef.current
          : (tracker?.getRecordedSamples() ?? []));

      const useMic = forceMicOn || (liveRefs.current.micEnabled && recorded.length > 0);
      const phraseScores = useMic ? scoreSamplesLocally(recorded, currentScore.phrases) : [];

      const summary = await session.submitRun(
        {
          song_slug: currentScore.slug,
          part: liveRefs.current.myPart,
          mic_enabled: useMic,
          accuracy_pct: null,
          phrase_scores: phraseScores,
          weakest_phrase_idx: null,
          tempo_scale: liveRefs.current.tempoScale,
        },
        currentScore.phrases,
        liveRefs.current.serviceSlug,
      );

      // Show end-of-run recap ONLY when live pitch feedback was active; mic-off runs complete silently.
      if (summary.mic_enabled && (summary.total_voiced_frames > 0 || forceMicOn)) {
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
      sampleBaseUrl: "/samples",
    });
    const tracker = new WorkletPitchTracker();
    audioEngineRef.current = engine;
    pitchTrackerRef.current = tracker;

    const canvas = canvasRef.current;
    if (canvas) {
      const renderer = new PitchRollRenderer(canvas, {
        onSeek: (snappedBeat) => {
          engine.seek(snappedBeat);
          setDisplayBeat(snappedBeat);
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
      rendererRef.current = renderer;
    }

    const unsubTracker = tracker.onFrame((frame) => {
      rendererRef.current?.pushPitchFrame(frame);
      recordLivePitchSample(frame);
      if (tracker.bleedHintRecommended || frame.isBleedUncertain) {
        setBleedRecommended(true);
      }
    });

    const unsubSongEnd = engine.onSongEnd(() => {
      setStatus("stopped");
      void finishRun(false);
    });

    const unsubState = engine.onStateChange((partial) => {
      if (partial.status) {
        setStatus(partial.status);
      }
    });

    let rafId = 0;
    let lastPhrase = -1;
    let lastStatus: PlaybackTransportStatus = "stopped";
    let lastUiBeat = -999;
    const snapScratch = snapScratchRef.current;
    const accScratch = accScratchRef.current;
    const tick = () => {
      const snap = engine.getPlaybackSnapshot(snapScratch);
      if (snap.status !== lastStatus) {
        lastStatus = snap.status;
        setStatus(snap.status);
      }

      if (Math.abs(snap.beat - lastUiBeat) >= 0.05) {
        lastUiBeat = snap.beat;
        setDisplayBeat(snap.beat);
      }

      const currentScore = scoreRef.current;
      const phraseIdx = resolveStagePhraseIndex(currentScore, snap.beat);
      if (phraseIdx !== lastPhrase) {
        lastPhrase = phraseIdx;
        setActivePhraseIndex(phraseIdx);
      }

      if (tracker.isActive) {
        tracker.updateTarget(snap.beat, engine.getActiveAccompaniment(snap.beat, accScratch));
      }

      const nowSec = typeof performance !== "undefined" ? performance.now() * 0.001 : 0;
      const livePitch = pitchLiveRef.current;
      const playingNow = snap.status === "playing" || snap.status === "counting-in";
      if (livePitch.zone !== null && nowSec - livePitch.lastFrameAtSec > 0.65) {
        livePitch.zone = null;
        livePitch.streakStartSec = 0;
        const idleMood: VoiceIconMood = playingNow ? "singing" : "idle";
        if (livePitch.mood !== idleMood || livePitch.label !== null) {
          livePitch.mood = idleMood;
          livePitch.label = null;
          setCompanionState({ mood: idleMood, label: null });
        }
      }

      const aura = auraReactiveRef.current;
      aura.energy = playingNow ? (livePitch.zone ? 0.85 : 0.42) : 0.14;
      aura.resonance = livePitch.zone === "in-pocket" ? 1 : 0;

      const rs = renderStateRef.current;
      rs.currentBeat = snap.beat;
      rs.myPart = liveRefs.current.myPart;
      rs.zoomMode = liveRefs.current.zoomMode;
      rs.audibleParts = ALL_AUDIBLE;
      rs.activeVerseNumber = liveRefs.current.activeVerseNumber;
      rs.activePhraseIndex = phraseIdx;
      rs.loop = liveRefs.current.loop;
      rs.countInBeatsRemaining = snap.countInBeatsRemaining;
      rs.isPlaying = playingNow;
      rs.palette = liveRefs.current.palette;
      rs.canvasTheme = liveRefs.current.designStyle.canvasTheme;
      rs.nowTimeSec = nowSec;
      rs.livePitchZone = livePitch.zone;
      rs.inPocketStreakSec =
        livePitch.zone === "in-pocket" && livePitch.streakStartSec > 0
          ? nowSec - livePitch.streakStartSec
          : 0;

      rendererRef.current?.render(rs);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (pitchCueTimerRef.current) clearTimeout(pitchCueTimerRef.current);
      unsubTracker();
      unsubSongEnd();
      unsubState();
      void tracker.dispose();
      void engine.dispose();
      rendererRef.current = null;
      audioEngineRef.current = null;
      pitchTrackerRef.current = null;
    };
  }, [finishRun, recordLivePitchSample]);

  // Ask for microphone permission automatically by default on Rehearsal Stage mount.
  useEffect(() => {
    if (micAutoAttemptedRef.current || micManuallyDisabledRef.current) return;
    micAutoAttemptedRef.current = true;
    void requestMicrophoneStart(false);
  }, [requestMicrophoneStart]);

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
    setLoop(null);
    setStatus("stopped");
    setDisplayBeat(0);
    simulatedSamplesRef.current = [];
    pitchTrackerRef.current?.clearSamples();
    rendererRef.current?.clearTrace();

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
      });
    };

    session
      .loadSong(slug)
      .then((detail) => applyScore(detail.score))
      .catch((err) => {
        if (!cancelled) {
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
        setDisplayBeat(beat);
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
        setDisplayBeat(beat);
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
          timbre: liveRefs.current.timbre,
          tempoScale: liveRefs.current.tempoScale,
          effectiveBpm: Math.round(baseBpm * liveRefs.current.tempoScale),
          countInEnabled: liveRefs.current.countInEnabled,
          zoomMode: liveRefs.current.zoomMode,
          micEnabled: liveRefs.current.micEnabled,
          micState: liveRefs.current.micState,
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

  const nextSundaySong = useMemo(() => {
    if (!serviceSet || serviceSet.songs.length === 0) return null;
    const ordered = [...serviceSet.songs].sort((a, b) => a.sort_order - b.sort_order);
    const idx = ordered.findIndex((s) => s.song_slug === slug);
    if (idx === -1 || idx + 1 >= ordered.length) return null;
    return ordered[idx + 1] ?? null;
  }, [serviceSet, slug]);

  const sectionPills = useMemo(() => {
    if (!score) return [];
    const pills: { label: string; startBeat: number; phraseIndex: number }[] = [];
    for (const phrase of score.phrases) {
      const label = phrase.section_name?.trim() || `Phrase ${phrase.index + 1}`;
      const prev = pills[pills.length - 1];
      if (score.is_strophic && prev && prev.label === label) {
        continue;
      }
      pills.push({ label, startBeat: phrase.start_beat, phraseIndex: phrase.index });
    }
    return pills;
  }, [score]);

  const startingNoteName = useMemo(() => {
    if (!score) return null;
    const target = findTargetNoteAtBeat(score, myPart, displayBeat);
    return target ? midiToNoteName(target.midi) : null;
  }, [score, myPart, displayBeat]);

  const handleTogglePlay = useCallback(async () => {
    const engine = audioEngineRef.current;
    const currentScore = scoreRef.current;
    if (!engine || !currentScore) return;
    const snap = engine.getPlaybackSnapshot();
    if (snap.status === "playing" || snap.status === "counting-in") {
      engine.pause();
      return;
    }
    await engine.play();
    if (
      !micManuallyDisabledRef.current &&
      micGestureRetryNeededRef.current &&
      !liveRefs.current.micEnabled
    ) {
      void requestMicrophoneStart(false);
    }
  }, [requestMicrophoneStart]);

  const handlePlayPitch = async () => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    const snap = engine.getPlaybackSnapshot();
    setPitchCueActive(true);
    if (pitchCueTimerRef.current) clearTimeout(pitchCueTimerRef.current);
    pitchCueTimerRef.current = setTimeout(() => setPitchCueActive(false), 1100);
    await engine.playStartingPitch(myPart, snap.beat);
  };

  const handleSeekBeat = useCallback((beat: number) => {
    const currentScore = scoreRef.current;
    const clamped = currentScore
      ? Math.max(0, Math.min(currentScore.total_beats, beat))
      : Math.max(0, beat);
    audioEngineRef.current?.seek(clamped);
    renderStateRef.current.currentBeat = clamped;
    setDisplayBeat(clamped);
    setActivePhraseIndex(resolveStagePhraseIndex(currentScore, clamped));
    rendererRef.current?.render(renderStateRef.current);
  }, []);

  const handleRestart = useCallback(() => {
    const targetBeat = loop ? loop.startBeat : 0;
    simulatedSamplesRef.current = [];
    pitchTrackerRef.current?.clearSamples();
    rendererRef.current?.clearTrace();
    handleSeekBeat(targetBeat);
  }, [handleSeekBeat, loop]);

  const handleTogglePhraseLoop = useCallback(() => {
    const currentScore = scoreRef.current;
    if (!currentScore || currentScore.phrases.length === 0) return;
    if (loop !== null) {
      setLoop(null);
      audioEngineRef.current?.updateConfig({ loop: null });
      return;
    }
    const phrase =
      currentScore.phrases[liveRefs.current.activePhraseIndex] ?? currentScore.phrases[0];
    if (!phrase) return;
    const nextLoop: LoopRange = {
      startBeat: phrase.start_beat,
      endBeat: phrase.end_beat,
      phraseIndex: phrase.index,
    };
    setLoop(nextLoop);
    audioEngineRef.current?.updateConfig({ loop: nextLoop });
    handleSeekBeat(phrase.start_beat);
    rendererRef.current?.clearTrace();
  }, [handleSeekBeat, loop]);

  // Desktop keyboard shortcuts for rehearsal flow.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (settingsOpen || songPickerOpen || recap !== null) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (event.code === "Space") {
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
        handleTogglePhraseLoop();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleRestart,
    handleSeekBeat,
    handleTogglePhraseLoop,
    handleTogglePlay,
    recap,
    settingsOpen,
    songPickerOpen,
  ]);

  const handleJumpToPhrase = (phraseIdx: number, startLoopAndPlay = false) => {
    if (!score) return;
    const phrase = score.phrases[phraseIdx] ?? score.phrases[0];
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
      audioEngineRef.current?.updateConfig({ loop: nextLoop });
      audioEngineRef.current?.stop();
      setDisplayBeat(phrase.start_beat);
      void audioEngineRef.current?.play(phrase.start_beat);
      return;
    }

    if (loop !== null) {
      const nextLoop: LoopRange = {
        startBeat: phrase.start_beat,
        endBeat: phrase.end_beat,
        phraseIndex: phrase.index,
      };
      setLoop(nextLoop);
      audioEngineRef.current?.updateConfig({ loop: nextLoop });
    }
    handleSeekBeat(phrase.start_beat);
  };

  const handleToggleMic = async () => {
    const tracker = pitchTrackerRef.current;
    if (!tracker) return;

    if (micEnabled) {
      micManuallyDisabledRef.current = true;
      await tracker.stop();
      setMicEnabled(false);
      setMicState("off");
      return;
    }

    micManuallyDisabledRef.current = false;
    await requestMicrophoneStart(true);
  };

  const handleSelectMyPart = (part: PartName) => {
    setMyPart(part);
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
  const myPartTokens = getPartColors(myPart, palette);
  const baseBpm = Math.max(40, Math.round(score?.default_bpm ?? 92));
  const effectiveBpm = Math.round(baseBpm * tempoScale);
  const tempoModified = effectiveBpm !== baseBpm;
  const isPlayingOrCounting = status === "playing" || status === "counting-in";

  const currentSongTitle =
    score?.title ??
    serviceSet?.songs.find((s) => s.song_slug === slug)?.song?.title ??
    allSongs.find((s) => s.slug === slug)?.title ??
    slug;

  const effectiveCompanionMood: VoiceIconMood =
    companionState.mood !== "idle" ? companionState.mood : isPlayingOrCounting ? "singing" : "idle";

  return (
    <main class="stage-shell" data-testid="stage-view">
      <AcousticAura style={designStyle} activePart={myPart} reactiveRef={auraReactiveRef} />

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
            class="stage-part-chip"
            style={{
              color: myPartTokens.main,
              background: myPartTokens.soft,
              borderColor: myPartTokens.border,
            }}
            aria-label={`Practicing ${myPart} — open settings to switch voice or verse`}
            data-testid="stage-part-badge"
            onClick={() => setSettingsOpen(true)}
          >
            <VoiceIcon
              family={designStyle.iconFamily}
              part={myPart}
              size={22}
              mood={effectiveCompanionMood}
            />
            <span class="stage-part-chip-name">{myPart}</span>
            {score && (
              <span class="stage-part-chip-meta">
                {score.beats_per_measure}/{score.beat_unit}
                {score.is_strophic && score.verses.length > 1 ? ` · V${activeVerseNumber}` : ""}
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
                    onClick={() => setViewMode(opt.id)}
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
              currentBeat={displayBeat}
              loop={loop}
              palette={palette}
              onSeekBeat={handleSeekBeat}
            />
          )}

          <div
            ref={canvasWrapRef}
            class={`stage-canvas-wrap ${viewMode === "sheet" ? "stage-pane-hidden" : ""}`}
          >
            <canvas
              ref={canvasRef}
              class="stage-canvas"
              data-testid="pitch-roll-canvas"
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
              }}
              onPointerMove={(e) => {
                rendererRef.current?.handlePointerMove(e.clientX, e.pointerId);
              }}
              onPointerUp={(e) => {
                rendererRef.current?.handlePointerUp(e.clientX, e.pointerId);
              }}
              onPointerCancel={(e) => {
                rendererRef.current?.handlePointerCancel(e.pointerId);
              }}
            />

            <div
              class={`live-voice-companion live-voice-${effectiveCompanionMood}`}
              data-testid="live-voice-companion"
              style={{
                borderColor:
                  effectiveCompanionMood === "in-pocket" ? "var(--sage)" : myPartTokens.border,
                color: myPartTokens.main,
              }}
            >
              <VoiceIcon
                family={designStyle.iconFamily}
                part={myPart}
                size={24}
                mood={effectiveCompanionMood}
              />
              {companionState.label && (
                <span class="live-companion-text">{companionState.label}</span>
              )}
            </div>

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
            title="Loop phrase (L)"
            data-testid="phrase-loop-btn"
            onClick={handleTogglePhraseLoop}
          >
            <IconLoop size={16} />
            <span class="expand-action-label">Loop</span>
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
        zoomMode={zoomMode}
        onSelectPart={handleSelectMyPart}
        onSelectVerse={(v) => setActiveVerseNumber(v)}
        onJumpSection={(idx) => handleJumpToPhrase(idx, false)}
        onChangeTimbre={(next) => {
          setTimbre(next);
          session.updatePrefs({ timbre: next });
          audioEngineRef.current?.updateConfig({ timbre: next });
          void audioEngineRef.current?.preloadTimbre(next);
        }}
        onChangeTempo={(next) => {
          setTempoScale(next);
          session.updatePrefs({ tempoScale: next });
          audioEngineRef.current?.updateConfig({ tempoScale: next });
        }}
        onToggleCountIn={(next) => {
          setCountInEnabled(next);
          session.updatePrefs({ countInEnabled: next });
          audioEngineRef.current?.updateConfig({ countInEnabled: next });
        }}
        onChangeZoom={(next) => {
          setZoomMode(next);
          session.updatePrefs({ zoomMode: next });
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
        onRunAgain={() => {
          setRecap(null);
          setLoop(null);
          audioEngineRef.current?.updateConfig({ loop: null });
          simulatedSamplesRef.current = [];
          pitchTrackerRef.current?.clearSamples();
          rendererRef.current?.clearTrace();
          setDisplayBeat(0);
          void audioEngineRef.current?.play(0);
        }}
        onNextSundaySong={(nextSlug) => {
          setRecap(null);
          props.onSwitchSong(nextSlug);
        }}
        onClose={() => setRecap(null)}
      />
    </main>
  );
}
