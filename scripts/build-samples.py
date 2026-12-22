# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy"]
# ///
"""Build public/samples/v2 from real recordings. macOS only (AudioToolbox AAC).

  uv run scripts/build-samples.py [piano|organ]

Sources go in .local/samples-src/ (git-ignored):
  salamander/raw/*.flac  https://github.com/sfzinstruments/SalamanderGrandPiano (CC BY 3.0),
                         {A,C,D#,F#}{1..5}v{6,10}.flac and harmL*.flac
  burea/x/<rank>/*.wav   http://familjenpalo.se/vpo/download BureaChurch.orgue (a zip, CC BY-SA 2.5 SE,
                         md5 ee1a50b1aba1dbe6cdef25a3d77512c5)

Each file is [note][gap][release]. The manifest gives the loop and release offsets. Notes are retuned
to equal temperament at A440, because singers tune against them.
"""

import json
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
from scipy.signal import correlate, sosfilt

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / ".local/samples-src"
OUT = ROOT / "public/samples/v2"
SR = 44_100
GAP = int(0.05 * SR)
LUFS = -21.0
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def read(path, cents=0.0):
    """Decode to 44.1 kHz stereo, shifting pitch by `cents` through the resampler."""
    probe = ["ffprobe", "-v", "error", "-show_entries", "stream=sample_rate", "-of", "csv=p=0", path]
    rate = int(subprocess.run(probe, capture_output=True, text=True, check=True).stdout.strip(",\n"))
    # The nearest whole rate is within 0.04 cents.
    af = f"asetrate={round(rate * 2 ** (cents / 1200))},aresample={SR}:filter_size=128:cutoff=0.97"
    cmd = ["ffmpeg", "-v", "error", "-i", path, "-af", af, "-ac", "2", "-f", "f32le", "-"]
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).reshape(-1, 2).astype(float)


def cents_off(x, midi):
    """Offset from equal temperament. Low strings and pipes are heard through partial 2 as well."""
    partials = (1, 2) if midi < 48 else (1,)
    seg = x[int(0.3 * SR) : int(2.3 * SR)]
    n = 1 << 20
    spec = sum(np.abs(np.fft.rfft(seg[:, c] * np.blackman(len(seg)), n)) for c in (0, 1))
    num = den = 0.0
    for k in partials:
        lo, hi = (int(hz(midi) * k * 2 ** (c / 1200) * n / SR) for c in (-60, 60))
        # Power centroid, because the three strings of one key can beat a few cents apart.
        power = spec[lo:hi] ** 2
        power[power < power.max() / 30] = 0
        w = power.sum()
        peak = lo + (np.arange(hi - lo) * power).sum() / w
        num += w * 1200 * np.log2(peak * SR / n / (hz(midi) * k))
        den += w
    return num / den


def loudness(x):
    """BS.1770 K-weighted level (48 kHz coefficients; the error at 44.1 kHz is common to all notes)."""
    sos = np.array(
        [
            [1.53512485958697, -2.69169618940638, 1.19839281085285, 1, -1.69065929318241, 0.73248077421585],
            [1.0, -2.0, 1.0, 1, -1.99004745483398, 0.99007225036621],
        ]
    )
    return -0.691 + 10 * np.log10((sosfilt(sos, x, axis=0) ** 2).mean(0).sum() + 1e-12)


def ramp(n):
    return (0.5 - 0.5 * np.cos(np.linspace(0, np.pi, n)))[:, None]


def write(timbre, stem, note, release, bitrate):
    peak = max(np.abs(note).max(), np.abs(release).max())
    if peak > 0.97:
        raise SystemExit(f"{timbre}/{stem} clips at {peak:.2f}; lower LUFS")
    pcm = np.concatenate([note, np.zeros((GAP, 2)), release]).astype(np.float32).tobytes()
    path = OUT / timbre / f"{stem}.m4a"
    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-"]
    cmd += ["-c:a", "aac_at", "-aac_at_mode", "cvbr", "-b:a", bitrate, "-movflags", "+faststart", path]
    subprocess.run(cmd, input=pcm, check=True)
    entry = {"url": f"{stem}.m4a", "releaseAt": round((len(note) + GAP) / SR, 6)}
    return path.stat().st_size, entry


def piano():
    entries, size = [], 0
    for midi in range(33, 85, 3):
        name = f"{NAMES[midi % 12]}{midi // 12 - 1}"
        for layer, velocity in (("soft", 6), ("full", 10)):
            path = SRC / f"salamander/raw/{name}v{velocity}.flac"
            x = read(path, -cents_off(read(path), midi))
            level = np.abs(x).max(1)
            x = x[max(0, int(np.argmax(level > 0.02 * level.max())) - 44) :][: int(6.5 * SR)]
            x[:44] *= ramp(44)
            fade = int(1.5 * SR)
            x[-fade:] *= 1 - ramp(fade)
            gain = 10 ** ((LUFS - loudness(x[:SR])) / 20)
            # Strings that keep ringing after the damper lands, 30 dB under the note.
            ring = read(SRC / f"salamander/raw/harmL{name}.flac")[: int(1.4 * SR)]
            ring *= 10 ** ((LUFS - 30 - loudness(ring[: SR // 2])) / 20)
            ring[-SR // 2 :] *= 1 - ramp(SR // 2)
            n, entry = write("piano", f"{midi}-{layer}", x * gain, ring, "128k")
            size += n
            entries.append({"midi": midi, "layer": layer, **entry})
    return entries, size


def release_cue(path):
    """Release marker from the RIFF chunks WavPack keeps verbatim."""
    raw = path.read_bytes()
    at = raw.rfind(b"cue ")
    if at < 0 or struct.unpack("<I", raw[at + 8 : at + 12])[0] < 1:
        raise SystemExit(f"{path} has no release cue")
    return struct.unpack("<I", raw[at + 32 : at + 36])[0]


# Rank folder, footage as semitones above 8', level in dB. Plenum foundation for hymn singing.
STOPS = [("HVPrincipal8", 0, 0), ("HVGedakt8", 0, -4), ("HVOktava4", 12, -3), ("HVOktava2", 24, -9)]


def best_match(x, target, lo, hi):
    """Offset in [lo, hi) where x best matches target, plus the normalized correlation there."""
    seg = x[lo : hi + len(target)].mean(1)
    t = target.mean(1)
    c = correlate(seg, t, "valid", method="fft")
    energy = np.convolve(seg**2, np.ones(len(t)), "valid")
    r = c / np.sqrt(energy * (t**2).sum() + 1e-12)
    return lo + int(r.argmax()), float(r.max())


def organ():
    entries, size, worst = [], 0, 1.0
    for midi in range(36, 85):
        stops = list(STOPS)
        if midi < 52:
            stops.append(("PEDSubbas16", -12, -6 - (midi - 36) * 0.75))
        ranks = []
        for folder, up, db in stops:
            path = SRC / f"burea/x/{folder}/{midi:03d}-{NAMES[midi % 12]}.wav"
            off = cents_off(read(path), midi + up)
            x = read(path, -off) * 10 ** (db / 20)
            ranks.append((x, int(release_cue(path) * 2 ** (off / 1200))))
        sustain = min(cue for _, cue in ranks) - int(0.02 * SR)
        note = sum(x[:sustain] for x, _ in ranks)
        # Skip the silence before the pipes speak so notes land on the beat.
        level = np.convolve(np.abs(note).max(1), np.ones(200) / 200, "same")
        lead = max(0, int(np.argmax(level > 0.12 * np.median(level[SR // 2 : SR]))) - 220)
        note = note[lead:]
        note[:220] *= ramp(220)
        sustain -= lead

        # Loop: bake a crossfade so the jump from loopEnd to loopStart is sample-continuous.
        fade = int(0.12 * SR)
        found = []
        last = min(int(1.7 * SR), sustain - SR - 2 * fade)
        for s in range(int(0.6 * SR), last, int(0.05 * SR)):
            at, r = best_match(note, note[s - fade : s], s + SR, sustain - fade)
            found.append((r, s, at + fade))
        r, start, end = max(found)
        worst = min(worst, r)
        w = ramp(fade)
        mix = note[end - fade : end] * (1 - w) + note[start - fade : start] * w
        note[end - fade : end] = mix / np.sqrt(w**2 + (1 - w) ** 2 + 2 * r * w * (1 - w))
        note = note[: end + int(0.02 * SR)]

        # Release: line each rank's tail up with its own phase at loopStart, so the player can enter
        # the tail in phase from anywhere in the loop.
        tail = np.zeros((int(1.9 * SR), 2))
        period = int(np.ceil(SR / hz(midi - 12 if midi < 52 else midi)))
        for x, cue in ranks:
            ref = x[lead + start : lead + start + 2 * period]
            at, _ = best_match(x, ref, cue - period // 2, cue + period)
            part = x[at : at + len(tail)]
            tail[: len(part)] += part
        tail[-SR // 2 :] *= 1 - ramp(SR // 2)

        gain = 10 ** ((LUFS - loudness(note[SR // 4 : end])) / 20)
        n, entry = write("organ", str(midi), note * gain, tail * gain, "112k")
        size += n
        loop = [round(start / SR, 6), round(end / SR, 6)]
        entries.append({"midi": midi, "layer": "full", **entry, "loop": loop})
    print(f"organ: worst loop correlation {worst:.3f}")
    return entries, size


CREDIT = {
    "piano": "Salamander Grand Piano V3 (Yamaha C5) by Alexander Holm\nhttps://archive.org/details/SalamanderGrandPianoV3\nCC BY 3.0 https://creativecommons.org/licenses/by/3.0/\nChanges: two of 16 layers, retuned to A440, trimmed, level-matched, AAC-encoded.\n",
    "organ": "Organ of Bureå Church, Sweden (Hammarberg, 1967), sampled by Lars Palo with Graham Goode\nhttp://familjenpalo.se/vpo/about-burea-church\nCC BY-SA 2.5 SE https://creativecommons.org/licenses/by-sa/2.5/se/ (these files carry the same licence)\nChanges: five ranks mixed, retuned to A440, looped, level-matched, AAC-encoded.\n",
}

if __name__ == "__main__":
    for timbre, build in (("piano", piano), ("organ", organ)):
        if sys.argv[1:] and timbre not in sys.argv[1:]:
            continue
        (OUT / timbre).mkdir(parents=True, exist_ok=True)
        entries, size = build()
        (OUT / timbre / "manifest.json").write_text(json.dumps({"timbre": timbre, "samples": entries}) + "\n")
        (OUT / timbre / "ATTRIBUTION.txt").write_text(CREDIT[timbre])
        print(f"{timbre}: {len(entries)} files, {size / 1e6:.2f} MB")
