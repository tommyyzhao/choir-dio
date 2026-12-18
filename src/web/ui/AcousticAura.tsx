import { useEffect, useRef, useState } from "preact/hooks";
import type { PartName } from "../../shared/baml.js";
import { getPartColors } from "../theme/palettes.js";
import type { DesignStyleSpec } from "../theme/styles.js";

export interface AuraReactiveState {
  energy: number;
  resonance: number;
  tempoPhase: number;
  touchX: number;
  touchY: number;
  touchPulse: number;
}

export function createInitialAuraReactiveState(): AuraReactiveState {
  return {
    energy: 0.14,
    resonance: 0,
    tempoPhase: 0,
    touchX: 0.5,
    touchY: 0.5,
    touchPulse: 0,
  };
}

export interface AcousticAuraProps {
  style: DesignStyleSpec;
  activePart: PartName;
  reactiveRef?: { current: AuraReactiveState };
  class?: string;
}

const VERTEX_SHADER = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
vec2 pos = vec2(
float((gl_VertexID & 1) << 2) - 1.0,
float((gl_VertexID & 2) << 1) - 1.0
);
vUv = pos * 0.5 + 0.5;
gl_Position = vec4(pos, 0.0, 1.0);
}
`;

// Monotonically integrated CPU uPhase prevents wave-phase rewinding or shimmering when playback pauses/resumes.
// GLSL is shipped unindented and comment-free (bundle budget). Shader sections: Pole-free top & bottom acoustic halos; Prismatic stained-glass caustics with tiny chromatic dispersion offset; Interactive gentle water ripple on pointer tap; Cathedral diagonal light envelope (calmest through the middle reading lane); Blend light and dark renders smoothly by uIsDark so theme toggles cross-fade without flashing.
const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uPhase;
uniform float uTouchTime;
uniform float uIsDark;
uniform float uIntensity;
uniform vec3 uBackColor;
uniform vec3 uPrimaryColor;
uniform vec3 uSecondaryColor;
uniform vec3 uTertiaryColor;
uniform vec3 uWarmGlow;
uniform float uEnergy;
uniform float uResonance;
uniform vec2 uTouch;
uniform float uTouchPulse;

float ringField(vec2 p, vec2 center, float aspect, float freq, float phase, float warp) {
vec2 d = p - center;
vec2 q = vec2(d.x * aspect * 0.78, d.y * 1.15);
float r = sqrt(dot(q, q) + 0.012);
float organic = r + warp * sin(q.x * 3.8 + phase * 0.4) * 0.35 + 0.025 * cos(q.x * 2.2 - phase * 0.3);
float wave = 0.5 + 0.5 * cos(organic * freq - phase);
wave = smoothstep(0.08, 0.96, wave);
wave = pow(wave, 1.5);
float env = exp(-r * r * 2.45);
return wave * env;
}

float causticField(vec2 uv, float aspect, float t, float scale, float sharp) {
vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5);
mat2 rot = mat2(0.84, -0.54, 0.54, 0.84);
vec2 q = (rot * p) * scale;
q += vec2(
0.26 * sin(q.y * 1.35 + t * 0.42) + 0.15 * cos(q.x * 1.15 - t * 0.28),
0.26 * cos(q.x * 1.25 - t * 0.36) + 0.15 * sin(q.y * 1.45 + t * 0.31)
);
float r1 = 0.5 + 0.5 * sin(q.x * 1.9 + sin(q.y * 1.6 + t * 0.55));
float r2 = 0.5 + 0.5 * sin(q.y * 1.85 - cos(q.x * 1.4 - t * 0.48));
float r3 = 0.5 + 0.5 * cos((q.x + q.y) * 1.42 + t * 0.38);
float crest = pow(clamp(r1 * r2 * 0.68 + r3 * 0.32, 0.0, 1.0), sharp);
return smoothstep(0.06, 0.94, crest);
}

void main() {
float aspect = uResolution.x / max(1.0, uResolution.y);
float phase = uPhase;
float warp = 0.03 + 0.014 * sin(phase * 0.48);

float topRings = ringField(vUv, vec2(0.5, 1.04), aspect, 19.0, phase, warp);
float botRings = ringField(vUv, vec2(0.5, -0.04), aspect, 18.0, phase * 0.9 + 1.1, warp);

float scale = mix(2.75, 2.7, uIsDark);
float sharp = mix(1.62, 1.72, uIsDark);
float cMain = causticField(vUv, aspect, phase * 0.85, scale, sharp);
float cPrism = causticField(vUv + vec2(0.014, -0.018), aspect, phase * 0.85 + 0.22, scale * 1.04, sharp);

vec2 dt = vUv - uTouch;
dt.x *= aspect;
float dr = sqrt(dot(dt, dt) + 0.002);
float touchWave = (0.5 + 0.5 * cos(dr * 26.0 - uTouchTime * 3.2)) * exp(-dr * dr * 9.5) * uTouchPulse;

float diag = clamp((vUv.y - 0.5) * 0.85 + (0.5 - vUv.x) * 0.55, -1.0, 1.0);
float sunWash = smoothstep(0.06, 0.72, abs(diag)) * 0.78 + 0.22;
float midCalm = smoothstep(0.05, 0.44, abs(vUv.y - 0.5));
float halos = topRings + botRings * 1.05;

float lightGlass = cMain * sunWash * 0.95 + halos * 0.42 + touchWave * 0.75;
float darkGlass = cMain * 0.85 + halos * 0.72 + touchWave * 0.8;
float glassField = mix(lightGlass, darkGlass, uIsDark);

vec3 sunGold = vec3(0.95, 0.78, 0.44);
float bandMix = clamp(vUv.y * 0.58 + 0.16 * sin(vUv.x * 3.8 + phase * 0.4), 0.0, 1.0);
vec3 prismBase = mix(uSecondaryColor, uPrimaryColor, bandMix);
vec3 prismEdge = mix(uTertiaryColor, sunGold, clamp(0.28 + 0.42 * sin(vUv.x * 4.2 + phase * 0.35), 0.0, 1.0));
vec3 prismTint = mix(prismBase, prismEdge, clamp(cPrism * 0.65, 0.0, 0.85));
vec3 resTint = mix(prismTint, uWarmGlow, clamp(uResonance * 0.68, 0.0, 0.68));

float darkStrength = (0.34 + 0.18 * uEnergy) * uIntensity * (0.42 + 0.58 * midCalm);
vec3 darkCol = mix(uBackColor, resTint * (1.16 + 0.26 * uResonance), clamp(glassField * darkStrength, 0.0, 0.86));
float darkCrest = smoothstep(0.62, 1.05, cMain * 0.72 + halos * 0.45) * 0.24 * uIntensity;
darkCol += mix(uTertiaryColor, uWarmGlow, 0.32 + 0.45 * uResonance) * darkCrest;

float lightStrength = (0.25 + 0.11 * uEnergy) * uIntensity * (0.36 + 0.64 * midCalm);
vec3 sunlitColor = mix(resTint, vec3(1.0, 0.985, 0.96), 0.32);
vec3 lightCol = mix(uBackColor, sunlitColor, clamp(glassField * lightStrength, 0.0, 0.48));
float lightCrest = smoothstep(0.66, 1.05, cMain * 0.72 + cPrism * 0.38) * 0.12 * uIntensity;
lightCol = mix(lightCol, mix(prismEdge, vec3(1.0), 0.36), lightCrest);

fragColor = vec4(mix(lightCol, darkCol, uIsDark), 1.0);
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function getHarmonizingParts(part: PartName): [PartName, PartName] {
  switch (part) {
    case "Soprano":
      return ["Tenor", "Alto"];
    case "Alto":
      return ["Bass", "Soprano"];
    case "Tenor":
      return ["Soprano", "Bass"];
    case "Bass":
      return ["Alto", "Tenor"];
  }
}

const SETTLE_EPS = 0.003;
const IDLE_POLL_MS = 100;
// ponytail: ~15fps playback drift at ~0.28x res — the aura only shows through blurred glass, and
// each WebGL frame is a full readback+commit on software-composited devices. Raise if it looks steppy.
const AURA_FRAME_MS = 66;

function near3(cur: readonly number[], target: readonly number[]): boolean {
  return (
    Math.abs((target[0] ?? 0) - (cur[0] ?? 0)) < SETTLE_EPS &&
    Math.abs((target[1] ?? 0) - (cur[1] ?? 0)) < SETTLE_EPS &&
    Math.abs((target[2] ?? 0) - (cur[2] ?? 0)) < SETTLE_EPS
  );
}

function lerp3(
  cur: [number, number, number],
  target: readonly [number, number, number],
  alpha: number,
): void {
  cur[0] += (target[0] - cur[0]) * alpha;
  cur[1] += (target[1] - cur[1]) * alpha;
  cur[2] += (target[2] - cur[2]) * alpha;
}

/**
 * Full-bleed WebGL2 stained-glass caustics & velvety acoustic aura.
 * Renders at 0.5x resolution for natural feathered softness and falls back to CSS gradients cleanly.
 */
export function AcousticAura(props: AcousticAuraProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fallbackMode, setFallbackMode] = useState(false);

  const targetRef = useRef({
    style: props.style,
    part: props.activePart,
  });
  targetRef.current = {
    style: props.style,
    part: props.activePart,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "low-power",
        preserveDrawingBuffer: false,
      });
    } catch {
      gl = null;
    }

    if (!gl) {
      setFallbackMode(true);
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      setFallbackMode(true);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      setFallbackMode(true);
      return;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      setFallbackMode(true);
      return;
    }

    const vao = gl.createVertexArray();
    const uResolution = gl.getUniformLocation(program, "uResolution");
    const uPhase = gl.getUniformLocation(program, "uPhase");
    const uTouchTime = gl.getUniformLocation(program, "uTouchTime");
    const uIsDark = gl.getUniformLocation(program, "uIsDark");
    const uIntensity = gl.getUniformLocation(program, "uIntensity");
    const uBackColor = gl.getUniformLocation(program, "uBackColor");
    const uPrimaryColor = gl.getUniformLocation(program, "uPrimaryColor");
    const uSecondaryColor = gl.getUniformLocation(program, "uSecondaryColor");
    const uTertiaryColor = gl.getUniformLocation(program, "uTertiaryColor");
    const uWarmGlow = gl.getUniformLocation(program, "uWarmGlow");
    const uEnergy = gl.getUniformLocation(program, "uEnergy");
    const uResonance = gl.getUniformLocation(program, "uResonance");
    const uTouch = gl.getUniformLocation(program, "uTouch");
    const uTouchPulse = gl.getUniformLocation(program, "uTouchPulse");

    const initStyle = targetRef.current.style;
    const [initSecPart, initTertPart] = getHarmonizingParts(targetRef.current.part);
    const curBack: [number, number, number] = [...initStyle.backdropRgb];
    const curPrimary: [number, number, number] = [
      ...getPartColors(targetRef.current.part, initStyle.palette).rgb,
    ];
    const curSecondary: [number, number, number] = [
      ...getPartColors(initSecPart, initStyle.palette).rgb,
    ];
    const curTertiary: [number, number, number] = [
      ...getPartColors(initTertPart, initStyle.palette).rgb,
    ];
    let curIntensity = initStyle.auraIntensity;
    let curIsDark = initStyle.tone === "dark" ? 1 : 0;
    let curEnergy = props.reactiveRef?.current.energy ?? 0.14;
    let curResonance = props.reactiveRef?.current.resonance ?? 0;
    let curPhase = 1.8;
    let touchClock = 0;

    let reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const motionMq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;

    let bufWidth = 180;
    let bufHeight = 320;
    let lastMs = performance.now();
    let lastDrawMs = 0;
    let rafId = 0;
    let disposed = false;

    const drawFrame = (nowMs: number) => {
      if (!gl || disposed || gl.isContextLost()) return;
      const dt = Math.max(0, Math.min(0.067, (nowMs - lastMs) * 0.001));
      lastMs = nowMs;
      lastDrawMs = nowMs;

      const { style, part } = targetRef.current;
      const [secPart, tertPart] = getHarmonizingParts(part);
      const pRgb = getPartColors(part, style.palette).rgb;
      const sRgb = getPartColors(secPart, style.palette).rgb;
      const tRgb = getPartColors(tertPart, style.palette).rgb;

      const alpha = reducedMotion ? 1 : 1 - Math.exp(-dt * 5.2);
      lerp3(curBack, style.backdropRgb, alpha);
      lerp3(curPrimary, pRgb, alpha);
      lerp3(curSecondary, sRgb, alpha);
      lerp3(curTertiary, tRgb, alpha);
      curIntensity += (style.auraIntensity - curIntensity) * alpha;
      curIsDark += ((style.tone === "dark" ? 1 : 0) - curIsDark) * alpha;

      const rx = props.reactiveRef?.current;
      const energyAlpha = reducedMotion ? 1 : 1 - Math.exp(-dt * 2.4);
      curEnergy += ((rx?.energy ?? 0.14) - curEnergy) * energyAlpha;
      curResonance += ((rx?.resonance ?? 0) - curResonance) * energyAlpha;

      if (!reducedMotion) {
        // Monotonic phase integration keeps caustics silk-smooth across pause, resume, and seek.
        curPhase += dt * (0.56 + 0.18 * curEnergy);
        touchClock += dt;
      }
      if (rx && rx.touchPulse > 0.001) {
        rx.touchPulse *= Math.exp(-dt * 3.8);
      }

      gl.viewport(0, 0, bufWidth, bufHeight);
      gl.useProgram(program);
      if (vao) gl.bindVertexArray(vao);

      gl.uniform2f(uResolution, bufWidth, bufHeight);
      gl.uniform1f(uPhase, reducedMotion ? 2.4 : curPhase);
      gl.uniform1f(uTouchTime, touchClock);
      gl.uniform1f(uIsDark, curIsDark);
      gl.uniform1f(uIntensity, curIntensity);
      gl.uniform3f(uBackColor, curBack[0], curBack[1], curBack[2]);
      gl.uniform3f(uPrimaryColor, curPrimary[0], curPrimary[1], curPrimary[2]);
      gl.uniform3f(uSecondaryColor, curSecondary[0], curSecondary[1], curSecondary[2]);
      gl.uniform3f(uTertiaryColor, curTertiary[0], curTertiary[1], curTertiary[2]);
      gl.uniform3f(uWarmGlow, 0.34, 0.86, 0.62);
      gl.uniform1f(uEnergy, curEnergy);
      gl.uniform1f(uResonance, curResonance);
      gl.uniform2f(uTouch, rx?.touchX ?? 0.5, rx?.touchY ?? 0.5);
      gl.uniform1f(uTouchPulse, rx?.touchPulse ?? 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const syncSize = (force = false) => {
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(120, rect.width || window.innerWidth || 390);
      const cssH = Math.max(120, rect.height || window.innerHeight || 844);
      const scale = cssW <= 540 ? 0.28 : 0.36;
      const nextW = Math.max(96, Math.min(480, Math.round(cssW * scale)));
      const nextH = Math.max(120, Math.min(480, Math.round(cssH * scale)));
      // Ignore small mobile browser toolbar collapse/expand deltas so the WebGL buffer never wipes mid-scroll.
      if (!force && Math.abs(nextW - bufWidth) < 16 && Math.abs(nextH - bufHeight) < 72) {
        return;
      }
      bufWidth = nextW;
      bufHeight = nextH;
      if (canvas.width !== bufWidth || canvas.height !== bufHeight) {
        canvas.width = bufWidth;
        canvas.height = bufHeight;
        // Redraw synchronously right after buffer reallocation so no blank frame can ever flash.
        drawFrame(performance.now());
      }
    };
    syncSize(true);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => syncSize(false));
      ro.observe(canvas);
    }

    // Settled = no playback energy, no touch ripple, and every lerped uniform at its target.
    // ponytail: caustics hold still while idle/paused (drift resumes on Play); the static frame
    // costs nothing, whereas ambient drift re-rasterized the aura and every glass blur above it.
    const settled = (): boolean => {
      const rx = props.reactiveRef?.current;
      if ((rx?.energy ?? 0.14) > 0.2 || (rx?.touchPulse ?? 0) > 0.001) return false;
      const { style, part } = targetRef.current;
      const [secPart, tertPart] = getHarmonizingParts(part);
      return (
        near3(curBack, style.backdropRgb) &&
        near3(curPrimary, getPartColors(part, style.palette).rgb) &&
        near3(curSecondary, getPartColors(secPart, style.palette).rgb) &&
        near3(curTertiary, getPartColors(tertPart, style.palette).rgb) &&
        Math.abs(style.auraIntensity - curIntensity) < SETTLE_EPS &&
        Math.abs((style.tone === "dark" ? 1 : 0) - curIsDark) < SETTLE_EPS &&
        Math.abs((rx?.energy ?? 0.14) - curEnergy) < SETTLE_EPS &&
        Math.abs((rx?.resonance ?? 0) - curResonance) < SETTLE_EPS
      );
    };

    let idleTimer = 0;
    const tick = (nowMs: number) => {
      if (disposed) return;
      if (settled()) {
        // Nothing to draw: poll cheaply (no frame requests) until playback, a tap or a theme change.
        lastMs = nowMs;
        if (!reducedMotion && !document.hidden) {
          idleTimer = window.setTimeout(() => tick(performance.now()), IDLE_POLL_MS);
        }
        return;
      }
      // ~20fps for the slow playback drift (each frame also re-blurs every glass panel above it);
      // 30fps while a touch ripple runs so the faster rings stay smooth.
      const frameMs = (props.reactiveRef?.current.touchPulse ?? 0) > 0.001 ? 32 : AURA_FRAME_MS;
      if (lastDrawMs === 0 || nowMs - lastDrawMs >= frameMs) {
        drawFrame(nowMs);
      }
      if (!reducedMotion && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const kick = () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(idleTimer);
      lastMs = performance.now();
      drawFrame(lastMs);
      if (!reducedMotion && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const onVisibility = () => {
      if (!document.hidden) kick();
    };
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      kick();
    };
    const onContextLost = (e: Event) => {
      e.preventDefault();
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(idleTimer);
      setFallbackMode(true);
    };

    document.addEventListener("visibilitychange", onVisibility);
    motionMq?.addEventListener?.("change", onMotionChange);
    canvas.addEventListener("webglcontextlost", onContextLost);
    kick();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(idleTimer);
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      motionMq?.removeEventListener?.("change", onMotionChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      if (gl && !gl.isContextLost()) {
        if (vao) gl.deleteVertexArray(vao);
        gl.deleteProgram(program);
      }
    };
  }, [props.reactiveRef]);

  const partTokens = getPartColors(props.activePart, props.style.palette);
  const [secPart] = getHarmonizingParts(props.activePart);
  const secTokens = getPartColors(secPart, props.style.palette);

  if (fallbackMode) {
    return (
      <div
        class={`acoustic-aura-layer acoustic-aura-fallback ${props.class ?? ""}`.trim()}
        aria-hidden="true"
        style={{
          "--aura-primary": partTokens.glow,
          "--aura-secondary": secTokens.glow,
        }}
      />
    );
  }

  return <canvas ref={canvasRef} class={`acoustic-aura-layer ${props.class ?? ""}`.trim()} />;
}
