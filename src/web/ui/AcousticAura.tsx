import { useEffect, useRef, useState } from "preact/hooks";
import type { PartName } from "../../shared/baml.js";
import { getPartColors } from "../theme/palettes.js";
import type { AuraMode, DesignStyleSpec } from "../theme/styles.js";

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
    energy: 0.12,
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

const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uTime;
uniform float uMode;
uniform float uIsDark;
uniform float uIntensity;
uniform vec3 uBackColor;
uniform vec3 uPrimaryColor;
uniform vec3 uSecondaryColor;
uniform vec3 uTertiaryColor;
uniform vec3 uWarmGlow;
uniform float uEnergy;
uniform float uResonance;
uniform float uTempoPhase;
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

void main() {
  float aspect = uResolution.x / max(1.0, uResolution.y);
  float phase = uTime * (0.75 + 0.45 * uEnergy) + uTempoPhase * 0.3;
  float warp = 0.032 + 0.016 * sin(uTime * 0.38);

  float freq = mix(20.0, 25.0, clamp(uMode * 0.25, 0.0, 1.0));
  if (uMode > 1.5 && uMode < 2.5) {
    freq = 14.0;
  } else if (uMode > 3.5) {
    freq = 15.0;
  }

  float topRings = ringField(vUv, vec2(0.5, 1.04), aspect, freq, phase, warp);
  float botRings = ringField(vUv, vec2(0.5, -0.04), aspect, freq * 0.96, phase * 0.92 + 1.1, warp);

  // Interactive soft water ripple on pointer tap/move
  vec2 dt = vUv - uTouch;
  dt.x *= aspect;
  float dr = sqrt(dot(dt, dt) + 0.002);
  float touchWave = (0.5 + 0.5 * cos(dr * 26.0 - uTime * 3.2)) * exp(-dr * dr * 9.5) * uTouchPulse;

  float bandMix = clamp(vUv.y * 0.65 + 0.14 * sin(vUv.x * 3.6 + uTime * 0.32), 0.0, 1.0);
  vec3 tintCore = mix(uSecondaryColor, uPrimaryColor, bandMix);
  vec3 tintEdge = mix(uPrimaryColor, uTertiaryColor, 0.5 + 0.5 * sin(phase * 0.3 + vUv.y * 2.6));
  vec3 resTint = mix(tintEdge, uWarmGlow, clamp(uResonance * 0.72, 0.0, 0.72));

  float halos = topRings + botRings * 1.05 + touchWave * 0.8;
  float midCalm = smoothstep(0.06, 0.42, abs(vUv.y - 0.5));

  vec3 col = uBackColor;
  if (uIsDark > 0.5) {
    float auraStrength = (0.34 + 0.24 * uEnergy) * uIntensity * (0.4 + 0.6 * midCalm);
    vec3 glowCol = mix(tintCore, resTint, 0.48) * (1.18 + 0.28 * uResonance);
    col = mix(col, glowCol, clamp(halos * auraStrength, 0.0, 0.86));
    float crest = smoothstep(0.68, 1.0, halos) * 0.22 * uIntensity;
    col += mix(uTertiaryColor, uWarmGlow, 0.3 + 0.45 * uResonance) * crest;
  } else {
    float auraStrength = (0.24 + 0.14 * uEnergy) * uIntensity * (0.35 + 0.65 * midCalm);
    vec3 airyColor = mix(resTint, vec3(1.0, 0.97, 0.99), 0.36);
    col = mix(col, airyColor, clamp(halos * auraStrength, 0.0, 0.46));
    float crest = smoothstep(0.72, 1.0, halos) * 0.09 * uIntensity;
    col = mix(col, mix(tintCore, vec3(1.0), 0.28), crest);
  }

  fragColor = vec4(col, 1.0);
}
`;

function modeToIndex(mode: AuraMode): number {
  switch (mode) {
    case "mist-rings":
      return 0;
    case "dusk-interference":
      return 1;
    case "pastel-clouds":
      return 2;
    case "stained-caustics":
      return 3;
    case "enamel-fog":
      return 4;
  }
}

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
 * Full-bleed velvety WebGL2 acoustic halo inspired by vibe-inspo.mov & svelte-fluid.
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
    const uTime = gl.getUniformLocation(program, "uTime");
    const uMode = gl.getUniformLocation(program, "uMode");
    const uIsDark = gl.getUniformLocation(program, "uIsDark");
    const uIntensity = gl.getUniformLocation(program, "uIntensity");
    const uBackColor = gl.getUniformLocation(program, "uBackColor");
    const uPrimaryColor = gl.getUniformLocation(program, "uPrimaryColor");
    const uSecondaryColor = gl.getUniformLocation(program, "uSecondaryColor");
    const uTertiaryColor = gl.getUniformLocation(program, "uTertiaryColor");
    const uWarmGlow = gl.getUniformLocation(program, "uWarmGlow");
    const uEnergy = gl.getUniformLocation(program, "uEnergy");
    const uResonance = gl.getUniformLocation(program, "uResonance");
    const uTempoPhase = gl.getUniformLocation(program, "uTempoPhase");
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
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(120, rect.width || window.innerWidth || 390);
      const cssH = Math.max(120, rect.height || window.innerHeight || 844);
      bufWidth = Math.max(160, Math.min(720, Math.round(cssW * 0.5)));
      bufHeight = Math.max(160, Math.min(720, Math.round(cssH * 0.5)));
      if (canvas.width !== bufWidth || canvas.height !== bufHeight) {
        canvas.width = bufWidth;
        canvas.height = bufHeight;
      }
    };
    syncSize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncSize);
      ro.observe(canvas);
    }

    const startMs = performance.now();
    let rafId = 0;
    let disposed = false;

    const drawFrame = (nowMs: number) => {
      if (!gl || disposed || gl.isContextLost()) return;
      const { style, part } = targetRef.current;
      const [secPart, tertPart] = getHarmonizingParts(part);
      const pRgb = getPartColors(part, style.palette).rgb;
      const sRgb = getPartColors(secPart, style.palette).rgb;
      const tRgb = getPartColors(tertPart, style.palette).rgb;

      const alpha = reducedMotion ? 1 : 0.08;
      lerp3(curBack, style.backdropRgb, alpha);
      lerp3(curPrimary, pRgb, alpha);
      lerp3(curSecondary, sRgb, alpha);
      lerp3(curTertiary, tRgb, alpha);
      curIntensity += (style.auraIntensity - curIntensity) * alpha;
      curIsDark += ((style.tone === "dark" ? 1 : 0) - curIsDark) * alpha;

      const rx = props.reactiveRef?.current;
      if (rx && rx.touchPulse > 0.001) {
        rx.touchPulse *= 0.94;
      }

      gl.viewport(0, 0, bufWidth, bufHeight);
      gl.useProgram(program);
      if (vao) gl.bindVertexArray(vao);

      gl.uniform2f(uResolution, bufWidth, bufHeight);
      gl.uniform1f(uTime, reducedMotion ? 2.4 : (nowMs - startMs) * 0.001);
      gl.uniform1f(uMode, modeToIndex(style.auraMode));
      gl.uniform1f(uIsDark, curIsDark);
      gl.uniform1f(uIntensity, curIntensity);
      gl.uniform3f(uBackColor, curBack[0], curBack[1], curBack[2]);
      gl.uniform3f(uPrimaryColor, curPrimary[0], curPrimary[1], curPrimary[2]);
      gl.uniform3f(uSecondaryColor, curSecondary[0], curSecondary[1], curSecondary[2]);
      gl.uniform3f(uTertiaryColor, curTertiary[0], curTertiary[1], curTertiary[2]);
      gl.uniform3f(uWarmGlow, 0.34, 0.86, 0.62);
      gl.uniform1f(uEnergy, rx?.energy ?? 0.14);
      gl.uniform1f(uResonance, rx?.resonance ?? 0);
      gl.uniform1f(uTempoPhase, rx?.tempoPhase ?? 0);
      gl.uniform2f(uTouch, rx?.touchX ?? 0.5, rx?.touchY ?? 0.5);
      gl.uniform1f(uTouchPulse, rx?.touchPulse ?? 0);

      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const tick = (nowMs: number) => {
      if (disposed) return;
      drawFrame(nowMs);
      if (!reducedMotion && !document.hidden) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const kick = () => {
      window.cancelAnimationFrame(rafId);
      drawFrame(performance.now());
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
      setFallbackMode(true);
    };

    document.addEventListener("visibilitychange", onVisibility);
    motionMq?.addEventListener?.("change", onMotionChange);
    canvas.addEventListener("webglcontextlost", onContextLost);
    kick();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(rafId);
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
