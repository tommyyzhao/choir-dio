import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  getPartNotes,
  PART_NAMES,
  type PartName,
  type PitchSample,
  type RecapSummary,
  type ServiceSet,
  type SongScore,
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
  octaveEquivalentCents,
} from "../../shared/player-contracts.js";
import { findPhraseIndexAtBeat, WebAudioEngine } from "../audio/engine.js";
import { formatVersePreview, type NotationLayout } from "../notation/engraver.js";
import { WorkletPitchTracker } from "../pitch/tracker.js";
import { PitchRollRenderer, type PitchRollRenderState } from "../stage/renderer.js";
import {
  type ClientSession,
  type ClientSessionSnapshot,
  scoreSamplesLocally,
} from "../state/session.js";
import { RecapSheet } from "./RecapSheet.js";
import { SettingsPopover } from "./SettingsPopover.js";
import { SheetMusicStage } from "./SheetMusicView.js";

export type StageViewMode = "split" | "sheet" | "pitch";
export type MicStatusState = "requesting" | "listening" | "off" | "blocked" | "unavailable";

export interface StageViewProps {
  slug: string;
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  serviceSet: ServiceSet | null;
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
    audibleParts: VoiceToggleMap;
    activeVerseNumber: number;
    activePhraseIndex: number;
    loop: LoopRange | null;
    timbre: TimbreId;
    tempoScale: number;
    countInEnabled: boolean;
    zoomMode: PitchZoomMode;
    micEnabled: boolean;
    micState: MicStatusState;
    viewMode: StageViewMode;
    sheetLayout: NotationLayout;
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

const AUDIO_MIX_OPTIONS: readonly { id: ScaffoldMode; label: string }[] = [
  { id: "solo", label: "Only My Part" },
  { id: "lead", label: "Mostly My Part" },
  { id: "blend", label: "All Parts Equal" },
  { id: "off", label: "Other Parts Only" },
];

const VIEW_MODE_OPTIONS: readonly { id: StageViewMode; label: string }[] = [
  { id: "split", label: "Side by Side" },
  { id: "sheet", label: "Sheet Music" },
  { id: "pitch", label: "Pitch Guide" },
];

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
  const fallback = notes[0];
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

function defaultSheetLayout(): NotationLayout {
  if (typeof window !== "undefined" && window.innerWidth >= 768) {
    return "grand";
  }
  return "part";
}

export function StageView(props: StageViewProps) {
  const { slug, session, snapshot, serviceSet } = props;

  const [score, setScore] = useState<SongScore | null>(
    () => session.getCachedSong(slug)?.score ?? null,
  );
  const [loading, setLoading] = useState(!score);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<PlaybackTransportStatus>("stopped");
  const [displayBeat, setDisplayBeat] = useState(0);
  const [myPart, setMyPart] = useState<PartName>(snapshot.preferredPart);
  const [scaffoldMode, setScaffoldMode] = useState<ScaffoldMode>(snapshot.prefs.scaffoldMode);
  const [audibleParts, setAudibleParts] = useState<VoiceToggleMap>({
    Soprano: true,
    Alto: true,
    Tenor: true,
    Bass: true,
  });
  const [timbre, setTimbre] = useState<TimbreId>(snapshot.prefs.timbre);
  const [tempoScale, setTempoScale] = useState<number>(snapshot.prefs.tempoScale);
  const [countInEnabled, setCountInEnabled] = useState<boolean>(snapshot.prefs.countInEnabled);
  const [zoomMode, setZoomMode] = useState<PitchZoomMode>(snapshot.prefs.zoomMode);
  const [viewMode, setViewMode] = useState<StageViewMode>("split");
  const [sheetLayout, setSheetLayout] = useState<NotationLayout>(() => defaultSheetLayout());
  const [activeVerseNumber, setActiveVerseNumber] = useState(1);
  const [activePhraseIndex, setActivePhraseIndex] = useState(0);
  const [loop, setLoop] = useState<LoopRange | null>(null);
  const [micEnabled, setMicEnabled] = useState(false);
  const [micState, setMicState] = useState<MicStatusState>("requesting");
  const [bleedRecommended, setBleedRecommended] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recap, setRecap] = useState<RecapSummary | null>(null);
  const [scrubLabel, setScrubLabel] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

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
    audibleParts,
    activeVerseNumber,
    activePhraseIndex,
    loop,
    countInBeatsRemaining: 0,
    isPlaying: false,
    isScrubbing: false,
  });

  const liveRefs = useRef({
    slug,
    myPart,
    scaffoldMode,
    audibleParts,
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
    sheetLayout,
    recapOpen: false,
    bleedHintVisible: false,
    serviceSlug: serviceSet?.slug ?? null,
  });

  liveRefs.current = {
    slug,
    myPart,
    scaffoldMode,
    audibleParts,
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
    sheetLayout,
    recapOpen: recap !== null,
    bleedHintVisible: micEnabled && bleedRecommended && !snapshot.bleedHintDismissed,
    serviceSlug: serviceSet?.slug ?? null,
  };

  useEffect(() => {
    setMyPart(snapshot.preferredPart);
    audioEngineRef.current?.updateConfig({ myPart: snapshot.preferredPart });
  }, [snapshot.preferredPart]);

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
        setStatusToast("No microphone access in this browser — continuing with audio rehearsal.");
        setTimeout(() => setStatusToast(null), 3500);
      }
      return false;
    }

    setMicState("requesting");
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      const ctx = engine.context ?? (AudioCtx ? new AudioCtx() : null);
      if (!ctx) {
        setMicEnabled(false);
        setMicState("unavailable");
        return false;
      }
      await tracker.start(ctx, engine.getLoopbackStream());
      micManuallyDisabledRef.current = false;
      micGestureRetryNeededRef.current = false;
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
            ? "Microphone permission was declined. Allow mic access in browser settings to see live pitch tuning."
            : "Microphone unavailable — audio rehearsal continues normally.",
        );
        setTimeout(() => setStatusToast(null), 3500);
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

      // Show end-of-run recap ONLY when live pitch feedback was actually active (never show a "Practice Logged" popup).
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
      audibleParts: liveRefs.current.audibleParts,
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

      const rs = renderStateRef.current;
      rs.currentBeat = snap.beat;
      rs.myPart = liveRefs.current.myPart;
      rs.zoomMode = liveRefs.current.zoomMode;
      rs.audibleParts = liveRefs.current.audibleParts;
      rs.activeVerseNumber = liveRefs.current.activeVerseNumber;
      rs.activePhraseIndex = phraseIdx;
      rs.loop = liveRefs.current.loop;
      rs.countInBeatsRemaining = snap.countInBeatsRemaining;
      rs.isPlaying = snap.status === "playing" || snap.status === "counting-in";

      rendererRef.current?.render(rs);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      unsubTracker();
      unsubSongEnd();
      unsubState();
      void tracker.dispose();
      void engine.dispose();
      rendererRef.current = null;
      audioEngineRef.current = null;
      pitchTrackerRef.current = null;
    };
  }, [finishRun]);

  // Ask for microphone permission automatically by default when entering Rehearsal Stage.
  useEffect(() => {
    if (micAutoAttemptedRef.current || micManuallyDisabledRef.current) return;
    micAutoAttemptedRef.current = true;
    void requestMicrophoneStart(false);
  }, [requestMicrophoneStart]);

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
        audibleParts: liveRefs.current.audibleParts,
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
          setError(err instanceof Error ? err.message : "Could not load song score.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, session]);

  // Expose Playwright / manual test hook cleanly on window.__choirDioTest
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
        return {
          slug: liveRefs.current.slug,
          currentBeat: snap?.beat ?? 0,
          status: snap?.status ?? "stopped",
          myPart: liveRefs.current.myPart,
          scaffoldMode: liveRefs.current.scaffoldMode,
          audibleParts: { ...liveRefs.current.audibleParts },
          activeVerseNumber: liveRefs.current.activeVerseNumber,
          activePhraseIndex: liveRefs.current.activePhraseIndex,
          loop: liveRefs.current.loop,
          timbre: liveRefs.current.timbre,
          tempoScale: liveRefs.current.tempoScale,
          countInEnabled: liveRefs.current.countInEnabled,
          zoomMode: liveRefs.current.zoomMode,
          micEnabled: liveRefs.current.micEnabled,
          micState: liveRefs.current.micState,
          viewMode: liveRefs.current.viewMode,
          sheetLayout: liveRefs.current.sheetLayout,
          traceCount: rendererRef.current?.getTraceCount() ?? 0,
          recapOpen: liveRefs.current.recapOpen,
          bleedHintVisible: liveRefs.current.bleedHintVisible,
        };
      },
    };
    return () => {
      delete window.__choirDioTest;
    };
  }, [finishRun]);

  const sundaySwitcherOptions = useMemo(() => {
    const entries = serviceSet
      ? [...serviceSet.songs].sort((a, b) => a.sort_order - b.sort_order)
      : [];
    const exists = entries.some((e) => e.song_slug === slug);
    if (!exists && score) {
      return [
        ...entries,
        {
          song_slug: score.slug,
          sort_order: entries.length + 1,
          liturgical_role: "Archive",
          song: {
            slug: score.slug,
            title: score.title,
            tune_name: score.tune_name ?? null,
            composer: score.composer ?? null,
            key_tonic_pc: score.key_tonic_pc,
            mode: score.mode,
            default_bpm: score.default_bpm,
            is_strophic: score.is_strophic,
            has_lyrics: score.verses.length > 0,
            verse_count: score.verses.length,
            phrase_count: score.phrases.length,
            version: 1,
          },
        },
      ];
    }
    return entries;
  }, [serviceSet, slug, score]);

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

  const handleTogglePlay = async () => {
    const engine = audioEngineRef.current;
    if (!engine || !score) return;
    if (status === "playing" || status === "counting-in") {
      engine.pause();
      return;
    }
    await engine.play();
    if (!micManuallyDisabledRef.current && micGestureRetryNeededRef.current && !micEnabled) {
      void requestMicrophoneStart(false);
    }
  };

  const handlePlayPitch = async () => {
    const engine = audioEngineRef.current;
    if (!engine) return;
    const snap = engine.getPlaybackSnapshot();
    await engine.playStartingPitch(myPart, snap.beat);
  };

  const handleSeekBeat = (beat: number) => {
    audioEngineRef.current?.seek(beat);
    renderStateRef.current.currentBeat = beat;
    setDisplayBeat(beat);
    setActivePhraseIndex(resolveStagePhraseIndex(scoreRef.current, beat));
    rendererRef.current?.render(renderStateRef.current);
  };

  const handleTogglePhraseLoop = () => {
    if (!score || score.phrases.length === 0) return;
    if (loop !== null) {
      setLoop(null);
      audioEngineRef.current?.updateConfig({ loop: null });
      return;
    }
    const phrase = score.phrases[activePhraseIndex] ?? score.phrases[0];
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
  };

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

  const handleToggleVoice = (part: PartName) => {
    const next: VoiceToggleMap = {
      ...audibleParts,
      [part]: !audibleParts[part],
    };
    setAudibleParts(next);
    audioEngineRef.current?.updateConfig({ audibleParts: next });
  };

  const bleedBannerVisible = micEnabled && bleedRecommended && !snapshot.bleedHintDismissed;

  const micCopy = (() => {
    switch (micState) {
      case "listening":
        return {
          title: "Microphone On",
          subtitle: "Live pitch feedback as you sing",
          btnLabel: "Turn Off Mic",
        };
      case "requesting":
        return {
          title: "Waiting for Microphone Permission",
          subtitle: "Allow access to see live pitch tuning while you sing",
          btnLabel: "Turn On Microphone",
        };
      case "blocked":
        return {
          title: "Microphone Permission Needed",
          subtitle: "Blocked in browser settings — allow mic to see live tuning feedback",
          btnLabel: "Turn On Microphone",
        };
      case "unavailable":
        return {
          title: "Audio Rehearsal Only",
          subtitle: "No microphone detected — tap to retry or sing along with your part",
          btnLabel: "Turn On Microphone",
        };
      case "off":
        return {
          title: "Microphone Off",
          subtitle: "Turn on to compare your singing pitch against the score",
          btnLabel: "Turn On Microphone",
        };
    }
  })();

  return (
    <main class="stage-shell" data-testid="stage-view">
      <header
        class={`stage-topbar ${status === "playing" ? "stage-topbar-dimmed" : ""}`}
        data-testid="stage-topbar"
      >
        <button
          type="button"
          class="btn btn-ghost"
          aria-label="Back to Sunday songs"
          data-testid="back-home-btn"
          onClick={props.onBack}
        >
          ←
        </button>

        <img src="/brand/saint-pauls-logo.png" alt="" class="stage-brand-mark" aria-hidden="true" />

        <select
          class="stage-song-select"
          aria-label="Switch Sunday song"
          data-testid="song-switcher"
          value={slug}
          onChange={(e) => {
            const nextSlug = (e.target as HTMLSelectElement).value;
            if (nextSlug && nextSlug !== slug) {
              props.onSwitchSong(nextSlug);
            }
          }}
        >
          {sundaySwitcherOptions.length > 0 ? (
            sundaySwitcherOptions.map((entry, index) => (
              <option key={entry.song_slug} value={entry.song_slug}>
                {serviceSet
                  ? `${serviceSet.label} (${index + 1}/${sundaySwitcherOptions.length}): `
                  : ""}
                {entry.song?.title ?? entry.song_slug}
              </option>
            ))
          ) : (
            <option value={slug}>{score?.title ?? slug}</option>
          )}
        </select>

        <button
          type="button"
          class="btn btn-ghost"
          aria-label="Rehearsal Settings"
          data-testid="settings-trigger"
          onClick={() => setSettingsOpen(true)}
        >
          ⚙
        </button>
      </header>

      <div class="stage-subbar-wrap">
        <fieldset class="view-mode-switch" aria-label="Rehearsal view mode">
          {VIEW_MODE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              class={`section-pill ${viewMode === opt.id ? "section-pill-navy" : ""}`}
              aria-pressed={viewMode === opt.id}
              data-testid={`view-mode-${opt.id}`}
              onClick={() => setViewMode(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </fieldset>

        {score && (score.is_strophic ? score.verses.length > 0 : sectionPills.length > 0) && (
          <nav class="stage-subbar" aria-label="Verses and sections">
            {score.is_strophic &&
              score.verses.map((v) => {
                const snippet = score.lyrics_enabled ? formatVersePreview(v, 4) : "";
                return (
                  <button
                    key={`v-${v.verse_number}`}
                    type="button"
                    class={`section-pill section-pill-verse ${
                      activeVerseNumber === v.verse_number ? "section-pill-active" : ""
                    }`}
                    aria-pressed={activeVerseNumber === v.verse_number}
                    data-testid={`verse-btn-${v.verse_number}`}
                    onClick={() => setActiveVerseNumber(v.verse_number)}
                  >
                    <span class="verse-pill-num">Verse {v.verse_number}</span>
                    {snippet && <span class="verse-pill-snippet">{snippet}</span>}
                  </button>
                );
              })}

            {!score.is_strophic &&
              sectionPills.map((sec) => {
                const isActive = activePhraseIndex === sec.phraseIndex;
                return (
                  <button
                    key={`${sec.phraseIndex}-${sec.label}`}
                    type="button"
                    class={`section-pill ${isActive ? "section-pill-active" : ""}`}
                    aria-pressed={isActive}
                    data-testid={`section-pill-${sec.phraseIndex}`}
                    onClick={() => handleJumpToPhrase(sec.phraseIndex, false)}
                  >
                    {sec.label}
                  </button>
                );
              })}
          </nav>
        )}
      </div>

      {bleedBannerVisible && (
        <div class="bleed-banner" role="status" data-testid="bleed-hint-banner">
          <span>
            Using speakers? Switch Audio Mix to <strong>Mostly My Part</strong> or{" "}
            <strong>Other Parts Only</strong>, or use headphones for sharper tracking.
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

      <div class={`stage-workspace stage-workspace-${viewMode}`} data-testid="stage-workspace">
        {viewMode !== "pitch" && (
          <SheetMusicStage
            score={score}
            myPart={myPart}
            activeVerseNumber={activeVerseNumber}
            currentBeat={displayBeat}
            loop={loop}
            layout={sheetLayout}
            onChangeLayout={setSheetLayout}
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

      <section class="stage-dock" aria-label="Rehearsal Controls">
        <div class="mic-status-bar" data-testid="mic-status-bar">
          <div class="mic-status-copy">
            <span
              class={`mic-dot ${
                micEnabled
                  ? "mic-dot-live"
                  : micState === "blocked"
                    ? "mic-dot-warn"
                    : "mic-dot-off"
              }`}
              aria-hidden="true"
            />
            <div class="mic-status-text">
              <strong>{micCopy.title}</strong>
              <span>{micCopy.subtitle}</span>
            </div>
          </div>

          <button
            type="button"
            class={`btn ${micEnabled ? "btn-active" : "btn-navy-outline"}`}
            aria-pressed={micEnabled}
            data-testid="mic-toggle-btn"
            onClick={handleToggleMic}
          >
            {micCopy.btnLabel}
          </button>
        </div>

        <div class="dock-row dock-transport">
          <button
            type="button"
            class="btn"
            aria-label="Play starting note"
            data-testid="starting-pitch-btn"
            onClick={handlePlayPitch}
          >
            ♩ Starting Note
          </button>

          <button
            type="button"
            class={`btn ${loop ? "btn-brass-active" : ""}`}
            aria-pressed={loop !== null}
            aria-label={loop ? "Disable phrase loop" : "Loop current phrase"}
            data-testid="phrase-loop-btn"
            onClick={handleTogglePhraseLoop}
          >
            ↺ Loop Phrase
          </button>

          <button
            type="button"
            class="btn btn-primary btn-play"
            data-testid="play-pause-btn"
            onClick={handleTogglePlay}
          >
            {status === "playing" || status === "counting-in" ? "⏸ PAUSE" : "▶ PLAY"}
          </button>
        </div>

        <div class="dock-row">
          <span class="dock-row-label">Your Part</span>
          <fieldset class="dock-segmented" aria-label="Your Part">
            {PART_NAMES.map((part) => {
              const active = myPart === part;
              return (
                <button
                  key={part}
                  type="button"
                  class={`dock-seg-btn ${active ? "dock-seg-btn-active" : ""}`}
                  aria-pressed={active}
                  aria-label={`Your Part ${part}`}
                  data-testid={`my-part-${part}`}
                  onClick={() => handleSelectMyPart(part)}
                >
                  {part}
                </button>
              );
            })}
          </fieldset>
        </div>

        <div class="dock-row">
          <span class="dock-row-label">Audio Mix</span>
          <fieldset class="dock-segmented dock-segmented-mix" aria-label="Audio Mix">
            {AUDIO_MIX_OPTIONS.map((opt) => {
              const active = scaffoldMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  class={`dock-seg-btn dock-seg-btn-mix ${active ? "dock-seg-btn-brass" : ""}`}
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

        <div class="dock-row">
          <span class="dock-row-label">Play Voices</span>
          <fieldset class="dock-segmented" aria-label="Play Voices">
            {PART_NAMES.map((part) => {
              const audible = audibleParts[part];
              return (
                <button
                  key={part}
                  type="button"
                  class={`dock-seg-btn ${audible ? "btn-active" : "dock-seg-btn-muted"}`}
                  aria-pressed={audible}
                  aria-label={`Play ${part} voice`}
                  data-testid={`voice-toggle-${part}`}
                  onClick={() => handleToggleVoice(part)}
                >
                  {part}
                </button>
              );
            })}
          </fieldset>
        </div>
      </section>

      <SettingsPopover
        open={settingsOpen}
        timbre={timbre}
        tempoScale={tempoScale}
        countInEnabled={countInEnabled}
        zoomMode={zoomMode}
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
        nextSundaySong={nextSundaySong}
        onPracticeWeakestPhrase={(idx) => handleJumpToPhrase(idx, true)}
        onPracticePhrase={(idx) => handleJumpToPhrase(idx, true)}
        onRunAgain={() => {
          setLoop(null);
          setRecap(null);
          simulatedSamplesRef.current = [];
          pitchTrackerRef.current?.clearSamples();
          rendererRef.current?.clearTrace();
          audioEngineRef.current?.updateConfig({ loop: null });
          audioEngineRef.current?.stop();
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
