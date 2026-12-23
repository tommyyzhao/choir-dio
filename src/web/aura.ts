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

// Shipped unindented and comment-free (bundle budget): halos top and bottom, then caustics, then a
// diagonal light envelope that stays calm through the middle where people read.
const FRAGMENT_SHADER = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform vec2 uResolution;
uniform float uIsDark;
uniform float uIntensity;
uniform vec3 uBackColor;
uniform vec3 uPrimaryColor;
uniform vec3 uSecondaryColor;
uniform vec3 uTertiaryColor;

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
float phase = 2.4;
float warp = 0.03 + 0.014 * sin(phase * 0.48);

float topRings = ringField(vUv, vec2(0.5, 1.04), aspect, 19.0, phase, warp);
float botRings = ringField(vUv, vec2(0.5, -0.04), aspect, 18.0, phase * 0.9 + 1.1, warp);

float scale = mix(2.75, 2.7, uIsDark);
float sharp = mix(1.62, 1.72, uIsDark);
float cMain = causticField(vUv, aspect, phase * 0.85, scale, sharp);
float cPrism = causticField(vUv + vec2(0.014, -0.018), aspect, phase * 0.85 + 0.22, scale * 1.04, sharp);

float diag = clamp((vUv.y - 0.5) * 0.85 + (0.5 - vUv.x) * 0.55, -1.0, 1.0);
float sunWash = smoothstep(0.06, 0.72, abs(diag)) * 0.78 + 0.22;
float midCalm = smoothstep(0.05, 0.44, abs(vUv.y - 0.5));
float halos = topRings + botRings * 1.05;

float lightGlass = cMain * sunWash * 0.95 + halos * 0.42;
float darkGlass = cMain * 0.85 + halos * 0.72;
float glassField = mix(lightGlass, darkGlass, uIsDark);

vec3 sunGold = vec3(0.95, 0.78, 0.44);
float bandMix = clamp(vUv.y * 0.58 + 0.16 * sin(vUv.x * 3.8 + phase * 0.4), 0.0, 1.0);
vec3 prismBase = mix(uSecondaryColor, uPrimaryColor, bandMix);
vec3 prismEdge = mix(uTertiaryColor, sunGold, clamp(0.28 + 0.42 * sin(vUv.x * 4.2 + phase * 0.35), 0.0, 1.0));
vec3 prismTint = mix(prismBase, prismEdge, clamp(cPrism * 0.65, 0.0, 0.85));

float darkStrength = 0.365 * uIntensity * (0.42 + 0.58 * midCalm);
vec3 darkCol = mix(uBackColor, prismTint * 1.16, clamp(glassField * darkStrength, 0.0, 0.86));
float darkCrest = smoothstep(0.62, 1.05, cMain * 0.72 + halos * 0.45) * 0.24 * uIntensity;
darkCol += mix(uTertiaryColor, vec3(0.34, 0.86, 0.62), 0.32) * darkCrest;

float lightStrength = 0.265 * uIntensity * (0.36 + 0.64 * midCalm);
vec3 sunlitColor = mix(prismTint, vec3(1.0, 0.985, 0.96), 0.32);
vec3 lightCol = mix(uBackColor, sunlitColor, clamp(glassField * lightStrength, 0.0, 0.48));
float lightCrest = smoothstep(0.66, 1.05, cMain * 0.72 + cPrism * 0.38) * 0.12 * uIntensity;
lightCol = mix(lightCol, mix(prismEdge, vec3(1.0), 0.36), lightCrest);

fragColor = vec4(mix(lightCol, darkCol, uIsDark), 1.0);
}
`;

export interface AuraLook {
  tone: string;
  glow: number;
  back: number[];
  parts: number[][];
}

/** Draws the stained glass behind the page: one still picture. False if the browser cannot. */
let draw: ((look: AuraLook) => void) | false | undefined;

export function drawAura(canvas: HTMLCanvasElement, look: AuraLook): boolean {
  draw ??= prepare(canvas) ?? false;
  if (!draw) return false;
  const { width, height } = canvas.getBoundingClientRect();
  const w = Math.max(96, Math.min(480, Math.round(width * 0.36)));
  const h = Math.max(120, Math.min(480, Math.round(height * 0.36)));
  // Mobile toolbars collapsing mid-scroll must not reallocate the buffer.
  if (Math.abs(w - canvas.width) >= 16 || Math.abs(h - canvas.height) >= 72) {
    canvas.width = w;
    canvas.height = h;
  }
  draw(look);
  return true;
}

function prepare(canvas: HTMLCanvasElement): ((look: AuraLook) => void) | undefined {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    powerPreference: "low-power",
  });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX_SHADER],
    [gl.FRAGMENT_SHADER, FRAGMENT_SHADER],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  const at = (name: string) => gl.getUniformLocation(program, name);
  return ({ tone, glow, back, parts: [first, second, third] }) => {
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(at("uResolution"), canvas.width, canvas.height);
    gl.uniform1f(at("uIsDark"), tone === "dark" ? 1 : 0);
    gl.uniform1f(at("uIntensity"), glow);
    gl.uniform3fv(at("uBackColor"), back);
    gl.uniform3fv(at("uPrimaryColor"), first ?? back);
    gl.uniform3fv(at("uSecondaryColor"), second ?? back);
    gl.uniform3fv(at("uTertiaryColor"), third ?? back);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
