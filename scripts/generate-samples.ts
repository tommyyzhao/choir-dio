import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  AUDIO_SAMPLE_FORMAT,
  midiToHz,
  type SampleManifestEntry,
  type SamplePackManifest,
  type TimbreId,
} from "../src/shared/player-contracts.js";

const execFileAsync = promisify(execFile);

const SAMPLE_RATE = 44_100;
const MIN_MIDI = 36; // C2
const MAX_MIDI = 84; // C6
const STEP_SEMITONES = 3; // Minor 3rd intervals
const MAX_TOTAL_BYTES = 1_500_000; // Strictly < 1.5 MB

const OUTPUT_ROOT = resolve(process.cwd(), "public/samples");
const SALAMANDER_BASE_URL = "https://tonejs.github.io/audio/salamander";
const SALAMANDER_NOTE_BY_MIDI: Record<number, string> = {
  36: "C2",
  39: "Ds2",
  42: "Fs2",
  45: "A2",
  48: "C3",
  51: "Ds3",
  54: "Fs3",
  57: "A3",
  60: "C4",
  63: "Ds4",
  66: "Fs4",
  69: "A4",
  72: "C5",
  75: "Ds5",
  78: "Fs5",
  81: "A5",
  84: "C6",
};

const SALAMANDER_ATTRIBUTION = `Piano samples derived from Salamander Grand Piano (Yamaha C5)
Recorded by Alexander Holm
Licensed under Creative Commons Attribution 3.0 Unported (CC-BY 3.0)
https://creativecommons.org/licenses/by/3.0/
Source mirror: https://github.com/Tonejs/audio/tree/master/salamander
`;

interface SampleJob {
  timbre: TimbreId;
  midi: number;
  durationSec: number;
  bitrate: string;
}

function resolveFfmpegPath(): string {
  const homebrew = "/opt/homebrew/bin/ffmpeg";
  return existsSync(homebrew) ? homebrew : "ffmpeg";
}

/** Deterministic PRNG so sample synthesis is reproducible across runs. */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function normalizePeak(samples: Float32Array, targetPeak: number): void {
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const abs = Math.abs(samples[i] ?? 0);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs <= 1e-6) return;
  const gain = targetPeak / maxAbs;
  for (let i = 0; i < samples.length; i++) {
    samples[i] = (samples[i] ?? 0) * gain;
  }
}

function synthesizePiano(midi: number, durationSec: number): Float32Array {
  const totalSamples = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(totalSamples);
  const f0 = midiToHz(midi);
  const rand = createSeededRandom(midi * 7919 + 17);

  // Bass strings have lower stiffness inharmonicity than treble strings.
  const pitchNorm = (midi - MIN_MIDI) / (MAX_MIDI - MIN_MIDI);
  const inharmonicity = 0.000032 * 2 ** (pitchNorm * 3.1);
  const maxHarmonics = Math.min(22, Math.floor((SAMPLE_RATE * 0.42) / f0));
  const brightnessExp = 1.2 + pitchNorm * 0.65;
  const attackSamples = Math.max(44, Math.floor((0.0022 - pitchNorm * 0.0009) * SAMPLE_RATE));
  const releaseSamples = Math.floor(0.065 * SAMPLE_RATE);

  const partialFreqs = new Float64Array(maxHarmonics);
  const partialFreqDetuned = new Float64Array(maxHarmonics);
  const partialAmps = new Float64Array(maxHarmonics);
  const partialTauFast = new Float64Array(maxHarmonics);
  const partialTauSlow = new Float64Array(maxHarmonics);

  // Slight unison string spread in mid/upper register (cents -> ratio).
  const unisonRatio = midi >= 44 ? 2 ** (0.42 / 1200) : 1.0;

  for (let k = 1; k <= maxHarmonics; k++) {
    const idx = k - 1;
    const stretch = Math.sqrt(1 + inharmonicity * k * k);
    const freq = k * f0 * stretch;
    partialFreqs[idx] = freq;
    partialFreqDetuned[idx] = freq * unisonRatio;

    // Felt hammer strike at ~1/7.3 string length softens 7th/14th partials.
    const strikeNode = 0.28 + 0.72 * Math.abs(Math.sin((k * Math.PI) / 7.3));
    // Warm low-mid boost around 200-550 Hz.
    const bodyWarmth = 1 + 0.35 * Math.exp(-(((freq - 320) / 260) ** 2));
    partialAmps[idx] = (strikeNode * bodyWarmth) / k ** brightnessExp;

    // Prompt decay + long singing aftersound; higher partials damp faster.
    const registerDecay = 1 - pitchNorm * 0.42;
    partialTauFast[idx] = (0.17 * registerDecay) / (1 + 0.32 * (k - 1));
    partialTauSlow[idx] = (durationSec * 0.78 * registerDecay) / (1 + 0.16 * (k - 1));
  }

  // Felt hammer thump noise (low-pass filtered short burst).
  let lpNoise = 0;
  const thumpDecay = 1 / (0.0045 * SAMPLE_RATE);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const attackEnv = i < attackSamples ? 0.5 * (1 - Math.cos((Math.PI * i) / attackSamples)) : 1.0;
    const tailStart = totalSamples - releaseSamples;
    const releaseEnv =
      i >= tailStart ? 0.5 * (1 + Math.cos((Math.PI * (i - tailStart)) / releaseSamples)) : 1.0;

    let sample = 0;
    for (let idx = 0; idx < maxHarmonics; idx++) {
      const freq = partialFreqs[idx] ?? 0;
      if (freq >= SAMPLE_RATE * 0.44) break;
      const amp = partialAmps[idx] ?? 0;
      const tauF = partialTauFast[idx] ?? 0.1;
      const tauS = partialTauSlow[idx] ?? 1.0;
      const env = 0.56 * Math.exp(-t / tauF) + 0.44 * Math.exp(-t / tauS);
      const phase1 = 2 * Math.PI * freq * t;
      const phase2 = 2 * Math.PI * (partialFreqDetuned[idx] ?? freq) * t + 0.11 * idx;
      const wave =
        midi >= 44 ? 0.55 * Math.sin(phase1) + 0.45 * Math.sin(phase2) : Math.sin(phase1);
      sample += amp * env * wave;
    }

    if (i < Math.floor(0.03 * SAMPLE_RATE)) {
      const white = rand() * 2 - 1;
      lpNoise = lpNoise * 0.86 + white * 0.14;
      const hammerEnv = Math.exp(-i * thumpDecay);
      const woodyBody = Math.sin(2 * Math.PI * Math.min(260, f0 * 1.8) * t);
      sample += (lpNoise * 0.08 + woodyBody * 0.04) * hammerEnv;
    }

    out[i] = sample * attackEnv * releaseEnv;
  }

  normalizePeak(out, 0.72);
  return out;
}

/**
 * Synthesizes a canonical church pipe organ (Great Principal Chorus: 8' Open Diapason +
 * 8' Stopped Bourdon + 4' Principal Octave + 2-2/3' Twelfth + 2' Fifteenth, with 16' Pedal
 * Subbass foundation in the bass register and authentic flue-pipe mouth-edge speech chiff).
 * Symmetrically paired rank micro-detuning keeps the mathematical pitch center locked at f0.
 */
function synthesizeChurchOrgan(midi: number, durationSec: number): Float32Array {
  const totalSamples = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(totalSamples);
  const f0 = midiToHz(midi);
  const rand = createSeededRandom(midi * 6151 + 91);

  const pitchNorm = (midi - MIN_MIDI) / (MAX_MIDI - MIN_MIDI);
  // Larger bass pipes speak slightly slower (~28ms); treble pipes speak crisply (~14ms).
  const attackSamples = Math.floor((0.028 - pitchNorm * 0.014) * SAMPLE_RATE);
  const releaseSamples = Math.floor(0.24 * SAMPLE_RATE);

  // Build composite harmonic table from canonical pipe ranks:
  // - 16' Pedal Subbass (sub-octave 0.5x) gently supports bass notes C2..D3
  // - 8' Principal (Diapason) + 8' Bourdon (warm odd harmonics)
  // - 4' Octave (2x harmonic series)
  // - 2-2/3' Nazard/Twelfth (3x harmonic series, tasteful choral blend)
  // - 2' Fifteenth (4x harmonic series, tapered in high treble so soprano never pierces)
  const bassPedalWeight = midi <= 50 ? 0.24 * (1 - Math.max(0, midi - 36) / 16) : 0;
  const octave4Weight = 0.62 * (1 - pitchNorm * 0.28);
  const twelfthWeight = 0.22 * (1 - pitchNorm * 0.45);
  const fifteenthWeight = 0.18 * (1 - pitchNorm * 0.62);

  interface OrganPartial {
    fMinus: number;
    fPlus: number;
    amp: number;
    onsetDelaySec: number;
    phase: number;
  }

  const partials: OrganPartial[] = [];
  const addRank = (
    mult: number,
    rankGain: number,
    harmonics: readonly number[],
    detuneCents: number,
    onsetDelaySec: number,
  ) => {
    if (rankGain <= 0.001) return;
    const detuneRatio = 2 ** (detuneCents / 1200);
    for (let h = 1; h <= harmonics.length; h++) {
      const w = harmonics[h - 1] ?? 0;
      if (w <= 0) continue;
      const freq = f0 * mult * h;
      if (freq < 28 || freq >= 11_500) continue;
      // Gentle sanctuary wood-case warmth around 260 Hz & 780 Hz + natural upper-pipe rolloff.
      const warmth =
        1 +
        0.18 * Math.exp(-(((freq - 260) / 180) ** 2)) +
        0.1 * Math.exp(-(((freq - 780) / 340) ** 2));
      const highTrim = 1 / (1 + (freq / (5200 - pitchNorm * 1100)) ** 2.2);
      partials.push({
        fMinus: freq / detuneRatio,
        fPlus: freq * detuneRatio,
        amp: rankGain * w * warmth * highTrim,
        onsetDelaySec,
        phase: rand() * Math.PI * 2,
      });
    }
  };

  // 16' Pedal Subbass (stopped wood, fundamental + soft 3rd)
  addRank(0.5, bassPedalWeight, [1.0, 0.12, 0.24], 0.35, 0.008);
  // 8' Principal (Diapason — canonical open metal flue pipe)
  addRank(1, 1.0, [1.0, 0.64, 0.46, 0.31, 0.19, 0.13, 0.075, 0.048, 0.025, 0.015], 0.42, 0);
  // 8' Stopped Bourdon / Gedackt (warm odd-harmonic body)
  addRank(1, 0.42, [0.9, 0.08, 0.38, 0.04, 0.14], 0.78, 0.003);
  // 4' Principal Octave (bright hymn foundation)
  addRank(2, octave4Weight, [1.0, 0.52, 0.34, 0.19, 0.1, 0.055], 0.65, 0.004);
  // 2-2/3' Nazard / Twelfth (harmonic cohesion for 4-part chords)
  addRank(3, twelfthWeight, [1.0, 0.26, 0.1], 0.9, 0.006);
  // 2' Fifteenth / Super Octave (crisp liturgical crown)
  addRank(4, fifteenthWeight, [1.0, 0.38, 0.14], 0.85, 0.005);

  // Band-pass flue-pipe speech transient ("chiff") centered near 2.4 * f0 (clamped 450..3200 Hz).
  const chiffEnd = Math.floor((0.032 - pitchNorm * 0.01) * SAMPLE_RATE);
  const chiffCenterHz = Math.max(450, Math.min(3200, f0 * 2.4));
  const chiffOmega = (2 * Math.PI * chiffCenterHz) / SAMPLE_RATE;
  const chiffR = 0.88;
  let bpY1 = 0;
  let bpY2 = 0;
  let bpX1 = 0;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const attackEnv = i < attackSamples ? 0.5 * (1 - Math.cos((Math.PI * i) / attackSamples)) : 1.0;
    const tailStart = totalSamples - releaseSamples;
    const releaseEnv =
      i >= tailStart ? 0.5 * (1 + Math.cos((Math.PI * (i - tailStart)) / releaseSamples)) : 1.0;

    // Microscopic steady windchest shimmer (~0.8%) — completely steady pitch, never vibrato.
    const windPressure = 0.992 + 0.008 * Math.sin(2 * Math.PI * 1.15 * t);

    let sample = 0;
    for (let p = 0; p < partials.length; p++) {
      const part = partials[p];
      if (!part) continue;
      const localT = t - part.onsetDelaySec;
      if (localT <= 0) continue;
      const rankRamp = localT < 0.014 ? localT / 0.014 : 1.0;
      sample +=
        part.amp *
        rankRamp *
        0.5 *
        (Math.sin(2 * Math.PI * part.fMinus * localT + part.phase) +
          Math.sin(2 * Math.PI * part.fPlus * localT - part.phase));
    }

    if (i < chiffEnd) {
      const white = rand() * 2 - 1;
      const bp =
        (1 - chiffR) * (white - bpX1) +
        2 * chiffR * Math.cos(chiffOmega) * bpY1 -
        chiffR * chiffR * bpY2;
      bpX1 = white;
      bpY2 = bpY1;
      bpY1 = bp;
      const chiffEnv = Math.sin((Math.PI * i) / chiffEnd);
      const chiffGain = 0.14 * (1 - pitchNorm * 0.45);
      sample += bp * chiffGain * chiffEnv;
    }

    out[i] = sample * attackEnv * releaseEnv * windPressure;
  }

  normalizePeak(out, 0.72);
  return out;
}

function encodeWav16BitMono(samples: Float32Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buf.writeUInt16LE(2, 32); // Block align
  buf.writeUInt16LE(16, 34); // Bits per sample
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buf;
}

async function fetchSalamanderSample(midi: number, scratchDir: string): Promise<string | null> {
  const noteName = SALAMANDER_NOTE_BY_MIDI[midi];
  if (!noteName) return null;
  const url = `${SALAMANDER_BASE_URL}/${noteName}.mp3`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.byteLength < 4096) return null;
    const rawPath = join(scratchDir, `salamander-${midi}.mp3`);
    await writeFile(rawPath, bytes);
    return rawPath;
  } catch {
    return null;
  }
}

async function encodeSampleToM4a(
  ffmpegPath: string,
  scratchDir: string,
  job: SampleJob,
  timbreDir: string,
  allowNetworkSamples: boolean,
): Promise<{ midi: number; fileBytes: number; url: string; source: "salamander" | "synth" }> {
  const outName = `${job.midi}.m4a`;
  const outPath = join(timbreDir, outName);

  if (job.timbre === "piano" && allowNetworkSamples) {
    const rawMp3Path = await fetchSalamanderSample(job.midi, scratchDir);
    if (rawMp3Path) {
      // Master real Yamaha C5 Salamander Grand Piano recording:
      // 1. Trim leading pre-attack silence so rhythmic hammer onset sits at t=0.
      // 2. Apply subtle acoustic clarity EQ (clean sub-rumble, gentle 240Hz mud cut, crisp 2.5kHz presence)
      //    plus register-balanced gain without dynamic pumping, and smooth natural tail fade.
      const fadeDur = 0.48;
      const fadeStart = Math.max(0.5, job.durationSec - fadeDur);
      const pitchNorm = (job.midi - MIN_MIDI) / (MAX_MIDI - MIN_MIDI);
      // Slight treble presence lift so upper choir voices project crisply on phone speakers
      const presenceGainDb = (1.6 + pitchNorm * 1.1).toFixed(2);
      const baseChain = [
        "silenceremove=start_periods=1:start_threshold=-52dB:start_silence=0.002",
        "highpass=f=32",
        "equalizer=f=240:t=q:w=1.2:g=-1.4",
        `treble=g=${presenceGainDb}:f=2500`,
        `atrim=0:${job.durationSec.toFixed(3)}`,
        `afade=t=out:st=${fadeStart.toFixed(3)}:d=${fadeDur.toFixed(3)}:curve=qsin`,
      ].join(",");

      // Pass 1: measure true peak after EQ/trim so every register normalizes cleanly without pumping.
      const probe = await execFileAsync(ffmpegPath, [
        "-v",
        "info",
        "-i",
        rawMp3Path,
        "-vn",
        "-af",
        `${baseChain},volumedetect`,
        "-f",
        "null",
        "-",
      ]);
      const peakMatch = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(probe.stderr);
      const detectedPeakDb = peakMatch ? Number.parseFloat(peakMatch[1] ?? "-6") : -6;
      const targetPeakDb = -1.8 + pitchNorm * 0.7; // -1.8 dB bass -> -1.1 dB treble
      const gainDb = Math.max(-4, Math.min(12, targetPeakDb - detectedPeakDb));
      const filterChain = `${baseChain},volume=${gainDb.toFixed(2)}dB,alimiter=limit=0.95:attack=2:release=40`;

      await execFileAsync(ffmpegPath, [
        "-y",
        "-v",
        "error",
        "-i",
        rawMp3Path,
        "-vn",
        "-af",
        filterChain,
        "-c:a",
        "aac",
        "-profile:a",
        "aac_low",
        "-ar",
        String(SAMPLE_RATE),
        "-ac",
        "2",
        "-b:a",
        job.bitrate,
        "-movflags",
        "+faststart",
        outPath,
      ]);

      const info = await stat(outPath);
      return {
        midi: job.midi,
        fileBytes: info.size,
        url: `/samples/${job.timbre}/${outName}`,
        source: "salamander",
      };
    }
  }

  const pcm =
    job.timbre === "piano"
      ? synthesizePiano(job.midi, job.durationSec)
      : synthesizeChurchOrgan(job.midi, job.durationSec);
  const wav = encodeWav16BitMono(pcm, SAMPLE_RATE);

  const wavPath = join(scratchDir, `${job.timbre}-${job.midi}.wav`);
  await writeFile(wavPath, wav);
  await execFileAsync(ffmpegPath, [
    "-y",
    "-v",
    "error",
    "-i",
    wavPath,
    "-vn",
    "-c:a",
    "aac",
    "-profile:a",
    "aac_low",
    "-ar",
    String(SAMPLE_RATE),
    "-ac",
    "1",
    "-b:a",
    job.bitrate,
    "-movflags",
    "+faststart",
    outPath,
  ]);

  const info = await stat(outPath);
  return {
    midi: job.midi,
    fileBytes: info.size,
    url: `/samples/${job.timbre}/${outName}`,
    source: "synth",
  };
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runNext(): Promise<void> {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      const item = items[idx];
      if (item === undefined) continue;
      results[idx] = await worker(item);
    }
  }

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, () => runNext());
  await Promise.all(runners);
  return results;
}

async function generateSamples(): Promise<void> {
  const ffmpegPath = resolveFfmpegPath();
  const allowNetworkSamples = !process.argv.includes("--synth-only");
  const midiNotes: number[] = [];
  for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi += STEP_SEMITONES) {
    midiNotes.push(midi);
  }

  const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.slice("--only=".length);
  const targetTimbres: readonly TimbreId[] =
    onlyArg === "organ" ? ["organ"] : onlyArg === "piano" ? ["piano"] : ["piano", "organ"];

  const scratchDir = await mkdtemp(join(tmpdir(), "choir-dio-samples-"));
  try {
    for (const timbre of targetTimbres) {
      const timbreDir = join(OUTPUT_ROOT, timbre);
      await mkdir(timbreDir, { recursive: true });

      const jobs: SampleJob[] = midiNotes.map((midi) => {
        const pitchNorm = (midi - MIN_MIDI) / (MAX_MIDI - MIN_MIDI);
        return {
          timbre,
          midi,
          durationSec: timbre === "piano" ? 3.8 - pitchNorm * 0.9 : 4.0,
          bitrate: timbre === "piano" ? "84k" : "64k",
        };
      });

      const encoded = await runPool(jobs, 4, (job) =>
        encodeSampleToM4a(ffmpegPath, scratchDir, job, timbreDir, allowNetworkSamples),
      );
      encoded.sort((a, b) => a.midi - b.midi);

      const entries: SampleManifestEntry[] = encoded.map((entry) => ({
        midi: entry.midi,
        url: entry.url,
        format: AUDIO_SAMPLE_FORMAT,
      }));

      const manifest: SamplePackManifest = {
        timbre,
        format: AUDIO_SAMPLE_FORMAT,
        samples: entries,
      };
      const manifestPath = join(timbreDir, "manifest.json");
      const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
      await writeFile(manifestPath, manifestJson, "utf8");

      let extraBytes = 0;
      if (timbre === "piano" && encoded.some((e) => e.source === "salamander")) {
        await writeFile(join(timbreDir, "ATTRIBUTION.txt"), SALAMANDER_ATTRIBUTION, "utf8");
        extraBytes = Buffer.byteLength(SALAMANDER_ATTRIBUTION, "utf8");
      }

      const timbreAudioBytes = encoded.reduce((sum, item) => sum + item.fileBytes, 0);
      const manifestBytes = Buffer.byteLength(manifestJson, "utf8");
      const timbreTotal = timbreAudioBytes + manifestBytes + extraBytes;

      const salamanderCount = encoded.filter((e) => e.source === "salamander").length;
      const sourceNote =
        timbre === "piano"
          ? ` (${salamanderCount}/${encoded.length} Yamaha C5 Salamander Grand)`
          : " (Great Principal Chorus 16'/8'/4'/2-2/3'/2')";
      console.log(
        `[samples] ${timbre}: ${encoded.length} notes, ${(timbreTotal / 1024).toFixed(1)} KiB${sourceNote}`,
      );
    }

    // Verify all manifests parse cleanly and measure exact on-disk total across all timbres.
    let totalBytes = 0;
    for (const timbre of ["piano", "organ"] as const) {
      const manifestPath = join(OUTPUT_ROOT, timbre, "manifest.json");
      const raw = await readFile(manifestPath, "utf8");
      const parsed = JSON.parse(raw) as SamplePackManifest;
      if (parsed.samples.length !== midiNotes.length) {
        throw new Error(`Expected ${midiNotes.length} samples in ${timbre} manifest`);
      }
      totalBytes += (await stat(manifestPath)).size;
      for (const s of parsed.samples) {
        totalBytes += (await stat(join(OUTPUT_ROOT, timbre, `${s.midi}.m4a`))).size;
      }
      const attrPath = join(OUTPUT_ROOT, timbre, "ATTRIBUTION.txt");
      if (existsSync(attrPath)) {
        totalBytes += (await stat(attrPath)).size;
      }
    }

    console.log(
      `[samples] total public/samples size: ${totalBytes} bytes (${(totalBytes / 1024).toFixed(1)} KiB / ${(totalBytes / 1_000_000).toFixed(3)} MB)`,
    );
    if (totalBytes >= MAX_TOTAL_BYTES) {
      throw new Error(
        `public/samples size ${totalBytes} bytes exceeds strict 1.5 MB (${MAX_TOTAL_BYTES} bytes) budget`,
      );
    }
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

await generateSamples();
