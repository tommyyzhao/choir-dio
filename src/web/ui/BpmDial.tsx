import { useEffect, useRef, useState } from "preact/hooks";
import { clampUserBpm, MAX_USER_BPM, MIN_USER_BPM } from "../../shared/player-contracts.js";

export const BPM_PER_REVOLUTION = 60;
const TWO_PI = Math.PI * 2;
const RAD_TO_DEG = 180 / Math.PI;
const DIAL_SIZE = 148;
const C = DIAL_SIZE / 2;
const HALO_R = 66;
const HALO_CIRC = TWO_PI * HALO_R;
const KNURL_R = 49;
const KNURL_STEP = (TWO_PI * KNURL_R) / 24;

export function wrapAngleDelta(deltaRad: number): number {
  if (!Number.isFinite(deltaRad)) return 0;
  let w = (deltaRad + Math.PI) % TWO_PI;
  if (w < 0) w += TWO_PI;
  w -= Math.PI;
  return w === -Math.PI ? Math.PI : w;
}

export function dialVelocityMultiplier(angularSpeedRadPerSec: number): number {
  const s = Math.abs(angularSpeedRadPerSec);
  if (!Number.isFinite(s) || s <= 2.5) return 1;
  if (s <= 12) {
    const t = (s - 2.5) / 9.5;
    return 1 + t * t * 5;
  }
  return 6 + Math.min(1, (s - 12) / 14) * 6;
}

export function applyDialAngleDelta(
  currentBpm: number,
  deltaRad: number,
  dtSec: number,
): { nextBpm: number; appliedDeltaRad: number } {
  const cur = clampUserBpm(currentBpm);
  if (!Number.isFinite(deltaRad) || Math.abs(deltaRad) < 1e-6) {
    return { nextBpm: cur, appliedDeltaRad: 0 };
  }
  const dt = Number.isFinite(dtSec) && dtSec > 0.001 ? dtSec : 0.016;
  const mult = dialVelocityMultiplier(Math.abs(deltaRad) / dt);
  const rawDelta = (deltaRad / TWO_PI) * BPM_PER_REVOLUTION * mult;
  const nextBpm = clampUserBpm(cur + rawDelta);
  const actual = nextBpm - cur;
  if (Math.abs(actual) < 1e-9) return { nextBpm, appliedDeltaRad: 0 };
  return { nextBpm, appliedDeltaRad: rawDelta !== 0 ? deltaRad * (actual / rawDelta) : 0 };
}

export function bpmToDialArcFraction(bpm: number): number {
  return Math.sqrt(clampUserBpm(bpm) / MAX_USER_BPM);
}

export function stepBpm(currentBpm: number, delta: number): number {
  return Math.round(clampUserBpm(Math.round(currentBpm) + delta));
}

export interface BpmDialProps {
  bpm: number;
  defaultBpm: number;
  isCompoundMeter?: boolean;
  timeSignatureLabel?: string;
  onChangeBpm: (nextBpm: number) => void;
}

interface DragState {
  id: number;
  sx: number;
  sy: number;
  py: number;
  angle: number | null;
  tMs: number;
  inCenter: boolean;
  moved: boolean;
  fracBpm: number;
}

export function BpmDial(props: BpmDialProps) {
  const bpm = Math.round(clampUserBpm(props.bpm));
  const defaultBpm = Math.round(clampUserBpm(props.defaultBpm));

  const dialRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const lastBpmRef = useRef(bpm);

  const [angleDeg, setAngleDeg] = useState(() => (bpm / BPM_PER_REVOLUTION) * 360);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(bpm));

  useEffect(() => {
    if (!dragRef.current && bpm !== lastBpmRef.current) {
      setAngleDeg((prev) => prev + ((bpm - lastBpmRef.current) / BPM_PER_REVOLUTION) * 360);
    }
    lastBpmRef.current = bpm;
    if (!editing) setDraft(String(bpm));
  }, [bpm, editing]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const commit = (next: number) => {
    const rounded = Math.round(clampUserBpm(next));
    if (rounded !== lastBpmRef.current) {
      setAngleDeg((prev) => prev + ((rounded - lastBpmRef.current) / BPM_PER_REVOLUTION) * 360);
      lastBpmRef.current = rounded;
    }
    if (rounded !== bpm) props.onChangeBpm(rounded);
  };

  const commitDraft = () => {
    setEditing(false);
    const n = draft.trim() ? Number(draft.trim()) : Number.NaN;
    if (Number.isFinite(n)) commit(n);
    else setDraft(String(bpm));
  };

  const onPointerDown = (e: PointerEvent) => {
    if (editing || (e.button !== 0 && e.pointerType === "mouse")) return;
    const rect = dialRef.current?.getBoundingClientRect();
    if (!rect) return;
    const inCenter = Boolean((e.target as HTMLElement | null)?.closest("[data-bpm-center='true']"));
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    dragRef.current = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      py: e.clientY,
      angle: Math.hypot(dx, dy) >= 14 ? Math.atan2(dy, dx) : null,
      tMs: performance.now(),
      inCenter,
      moved: false,
      fracBpm: bpm,
    };
    try {
      dialRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events.
    }
    if (!inCenter) {
      setDragging(true);
      dialRef.current?.focus();
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const rect = dialRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (!d.moved) {
      if (d.inCenter && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 6) return;
      d.moved = true;
      setDragging(true);
      dialRef.current?.focus();
    }
    const now = performance.now();
    const dt = Math.max(0.004, (now - d.tMs) / 1000);
    const dx = e.clientX - (rect.left + rect.width / 2);
    const dy = e.clientY - (rect.top + rect.height / 2);
    let deltaRad = 0;
    if (Math.hypot(dx, dy) >= 14) {
      const a = Math.atan2(dy, dx);
      deltaRad = d.angle !== null ? wrapAngleDelta(a - d.angle) : -(e.clientY - d.py) * 0.03;
      d.angle = a;
    } else {
      deltaRad = -(e.clientY - d.py) * 0.03;
      d.angle = null;
    }
    d.py = e.clientY;
    d.tMs = now;
    if (Math.abs(deltaRad) < 1e-5) return;

    const { nextBpm, appliedDeltaRad } = applyDialAngleDelta(d.fracBpm, deltaRad, dt);
    d.fracBpm = nextBpm;
    if (appliedDeltaRad !== 0) setAngleDeg((prev) => prev + appliedDeltaRad * RAD_TO_DEG);
    const rounded = Math.round(nextBpm);
    if (rounded !== lastBpmRef.current) {
      lastBpmRef.current = rounded;
      props.onChangeBpm(rounded);
    }
  };

  const finishDrag = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    try {
      if (dialRef.current?.hasPointerCapture?.(e.pointerId)) {
        dialRef.current.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic events.
    }
    if (d.inCenter && !d.moved) {
      setDraft(String(bpm));
      setEditing(true);
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (editing) return;
    e.preventDefault();
    const dom = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? -e.deltaY : e.deltaX;
    if (dom !== 0) commit(stepBpm(bpm, (dom > 0 ? 1 : -1) * (e.shiftKey ? 10 : 1)));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing) return;
    const fine = e.shiftKey ? 10 : 1;
    const map: Record<string, number> = {
      ArrowUp: stepBpm(bpm, fine),
      ArrowRight: stepBpm(bpm, fine),
      ArrowDown: stepBpm(bpm, -fine),
      ArrowLeft: stepBpm(bpm, -fine),
      PageUp: stepBpm(bpm, 50),
      PageDown: stepBpm(bpm, -50),
      Home: MIN_USER_BPM,
      End: MAX_USER_BPM,
    };
    if (e.key in map) {
      e.preventDefault();
      commit(map[e.key] as number);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setDraft(String(bpm));
      setEditing(true);
    }
  };

  const arcOffset = HALO_CIRC * (1 - bpmToDialArcFraction(bpm));
  const defRad = (bpmToDialArcFraction(defaultBpm) * 360 - 90) * (Math.PI / 180);

  return (
    <div class="bpm-dial-block">
      <div class="bpm-dial-row">
        <button
          type="button"
          class="bpm-nudge-btn"
          aria-label="Decrease tempo"
          disabled={bpm <= MIN_USER_BPM}
          onClick={(e) => commit(stepBpm(bpm, e.shiftKey ? -10 : -1))}
        >
          −
        </button>

        <div
          ref={dialRef}
          class={`bpm-dial ${dragging ? "bpm-dial-dragging" : ""} ${bpm === 0 ? "bpm-dial-zero" : ""}`}
          role="slider"
          tabIndex={0}
          aria-label="Tempo in beats per minute"
          aria-valuemin={MIN_USER_BPM}
          aria-valuemax={MAX_USER_BPM}
          aria-valuenow={bpm}
          aria-valuetext={`${bpm} BPM`}
          data-testid="bpm-dial"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onWheel={onWheel}
          onKeyDown={onKeyDown}
        >
          <svg
            class="bpm-dial-svg"
            viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
            width={DIAL_SIZE}
            height={DIAL_SIZE}
            aria-hidden="true"
          >
            <circle
              class="bpm-dial-halo-track"
              cx={C}
              cy={C}
              r={HALO_R}
              fill="none"
              stroke-width="3.5"
            />
            <circle
              class="bpm-dial-halo-fill"
              cx={C}
              cy={C}
              r={HALO_R}
              fill="none"
              stroke-width="3.5"
              stroke-linecap="round"
              stroke-dasharray={`${HALO_CIRC}`}
              stroke-dashoffset={`${arcOffset}`}
              transform={`rotate(-90 ${C} ${C})`}
            />
            <circle
              class="bpm-dial-default-dot"
              cx={C + Math.cos(defRad) * HALO_R}
              cy={C + Math.sin(defRad) * HALO_R}
              r="3"
            />
            <g
              class="bpm-dial-rotor"
              style={{
                transform: `rotate(${angleDeg.toFixed(2)}deg)`,
                transformOrigin: `${C}px ${C}px`,
              }}
            >
              <circle class="bpm-dial-body" cx={C} cy={C} r="55" />
              <circle
                class="bpm-dial-knurl"
                cx={C}
                cy={C}
                r={KNURL_R}
                fill="none"
                stroke-width="5"
                stroke-dasharray={`1.4 ${(KNURL_STEP - 1.4).toFixed(2)}`}
              />
              <circle class="bpm-dial-thumb-dot" cx={C} cy={C - 42} r="4.2" />
            </g>
          </svg>

          <div class="bpm-dial-center" data-bpm-center="true">
            {editing ? (
              <div class="bpm-dial-input-wrap">
                <input
                  ref={inputRef}
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  class="bpm-dial-input"
                  aria-label="Enter tempo in BPM"
                  data-testid="bpm-input"
                  value={draft}
                  onInput={(e) =>
                    setDraft((e.target as HTMLInputElement).value.replace(/[^0-9]/g, ""))
                  }
                  onBlur={commitDraft}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitDraft();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setDraft(String(bpm));
                      setEditing(false);
                    }
                  }}
                />
                <span class="bpm-dial-unit">BPM</span>
              </div>
            ) : (
              <button
                type="button"
                class="bpm-dial-readout-btn"
                title="Tap to type exact BPM (0–2000)"
                aria-label={`${bpm} BPM — tap to type exact tempo`}
                onClick={(e) => {
                  if (e.detail === 0) {
                    setDraft(String(bpm));
                    setEditing(true);
                  }
                }}
              >
                <strong class="bpm-dial-value" data-testid="settings-bpm-value">
                  <span class="bpm-dial-number">{bpm}</span> <span class="bpm-dial-unit">BPM</span>
                </strong>
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          class="bpm-nudge-btn"
          aria-label="Increase tempo"
          disabled={bpm >= MAX_USER_BPM}
          onClick={(e) => commit(stepBpm(bpm, e.shiftKey ? 10 : 1))}
        >
          +
        </button>
      </div>

      <div class="bpm-dial-caption" aria-hidden="true">
        {props.isCompoundMeter && props.timeSignatureLabel
          ? `${props.timeSignatureLabel} dotted-quarter · Default ${defaultBpm} · 0–2000`
          : `Default ${defaultBpm} · Spin 0–2000 or tap number`}
      </div>
    </div>
  );
}
