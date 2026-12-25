"""page-check.py <workspace>: does every song match a second, independent reading of its printed page?

Reads each page image with homr (optical music recognition, about 20 s a page, cached beside the page
as <page>.omr), then compares pitches, lengths and held notes in all four voices. Writes
<workspace>/page-check.json, which remote `ingest publish` requires. A difference is a question, not a
verdict: look at the page, then fix the song or give the reason in <workspace>/page-accept.json as
{"<slug>": {"<difference text>": "<reason>"}}. For a page homr cannot read, such as plainsong, give one
reason for the whole song, naming the other check it passed: {"<slug>": "<reason>"}.

ponytail: lyrics are not compared, and neither is which voice sings which note of a chord. Add both if
errors of that kind ever show up.
"""
import hashlib
import json
import pathlib
import re
import subprocess
import sys

HOMR = ["uvx", "--python", "3.13", "homr[cpu]==1.0.0", "--no-title"]
STEP = dict(C=0, D=2, E=4, F=5, G=7, A=9, B=11)
ALTER = {"#": 1, "b": -1, "##": 2, "bb": -2}
NAMES = "C C# D Eb E F F# G Ab A Bb B".split()
PARTS = ("Soprano", "Alto", "Tenor", "Bass")


def read_page(image):
    """Staves of [(notes {(midi, quarters)}, slurs {midi: "S"|"E"|"SE"})], one entry per onset."""
    log = image.with_name(image.name + ".omr")
    if not log.exists():
        run = subprocess.run([*HOMR, image.name], cwd=image.parent, capture_output=True, text=True, timeout=900)
        for extra in (".musicxml", "_teaser.png"):
            image.with_name(image.stem + extra).unlink(missing_ok=True)
        if "Writing XML" not in run.stdout + run.stderr:
            return []  # a page without music, or one the reader cannot use
        log.write_text(run.stdout + run.stderr)
    staves = []
    for staff in re.search(r"Writing XML \[\[(.*)\]\]\n", log.read_text())[1].split("], ["):
        onsets, chord = [], False
        for token in staff.split(", "):
            kind, name, alter, *_ = token.split() + ["_", "_"]
            if kind == "chord":
                chord = True
                continue
            length = re.fullmatch(r"note_(\d+)(\.*)", kind)
            if length and name not in "._":
                quarters = (4 / int(length[1]) if int(length[1]) else 8) * (2 - 0.5 ** len(length[2]))
                midi = 12 * (int(name[1:]) + 1) + STEP[name[0]] + ALTER.get(alter, 0)
                slur = ("S" if "slurStart" in token else "") + ("E" if "slurStop" in token else "")
                if not (chord and onsets):
                    onsets.append((set(), {}))
                onsets[-1][0].add((midi, quarters))
                onsets[-1][1][midi] = onsets[-1][1].get(midi, "") + slur
            chord = False
        staves.append(onsets)
    return staves


def song_onsets(song, parts):
    """[(beat, {(midi, quarters)})] with tied pieces joined."""
    onsets = {}
    for part in parts:
        held = None
        for note in sorted(song["parts"][part], key=lambda n: n["start_beat"]):
            start, length = note["start_beat"], note["duration_beat"]
            if held and not note["articulated"] and held[1] == note["midi"] and abs(held[0] + held[2] - start) < 1e-6:
                held[2] += length
                continue
            held = [start, note["midi"], length]
            onsets.setdefault(round(start, 4), []).append(held)
    return [
        (beat, {(m, round(q * 4 / song["beat_unit"], 4)) for _, m, q in notes})
        for beat, notes in sorted(onsets.items())
    ]


def sounding(song, beat):
    """Pitches heard at a beat, sung or only played."""
    lines = [*song["parts"].values(), song.get("accompaniment") or []]
    return {n["midi"] for line in lines for n in line if -1e-6 <= beat - n["start_beat"] < n["duration_beat"] - 1e-6}

def likeness(ours, page):
    a, b = {m for m, _ in ours}, {m for m, _ in page}
    return 2.0 if ours == page else 1.6 if a == b else 1.5 * len(a & b) / len(a | b) - 0.5


def align(ours, page):
    """Best order-preserving pairing. The page may hold other songs before and after this one."""
    n, m = len(ours), len(page)
    best = [[0.0] * (m + 1) for _ in range(n + 1)]
    move = [[2] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        best[i][0], move[i][0] = -0.6 * i, 1
        for j in range(1, m + 1):
            options = (
                best[i - 1][j - 1] + likeness(ours[i - 1][1], page[j - 1][0]),
                best[i - 1][j] - 0.6,
                best[i][j - 1] - (0 if i == n else 0.4),
            )
            k = max((2, 0, 1), key=lambda x: options[x])
            best[i][j], move[i][j] = options[k], k
    pairs, i, j = [], n, m
    while i or j:
        k = move[i][j]
        i, j = i - (k != 2), j - (k != 1)
        if k != 2 or 0 < i < n:
            pairs.append((i if k != 2 else None, j if k != 1 else None))
    return best[n][m], pairs[::-1]


def join_ties(rows):
    """A held note printed as tied pieces is not a difference."""
    for k, (_, ours, page) in enumerate(rows):
        for midi, want in ours - page:
            have = next((q for m, q in page if m == midi), None)
            if have is None or have >= want:
                continue
            total, used = have, []
            for later in rows[k + 1 :]:
                piece = next(((m, q) for m, q in later[2] if m == midi), None)
                if piece:
                    total += piece[1]
                    used.append((later[2], piece))
                if total >= want - 1e-6 or any(m == midi for m, _ in later[1]):
                    break
            if abs(total - want) < 1e-6:
                page.discard((midi, have))
                page.add((midi, want))
                for notes, piece in used:
                    notes.discard(piece)


def show(notes):
    return " ".join(f"{NAMES[m % 12]}{m // 12 - 1}x{q:g}" for m, q in sorted(notes, reverse=True)) or "nothing"


def compare(song, pages):
    def fit(parts):
        ours = song_onsets(song, parts)
        fits = []
        for k in range(max((len(p) for p in pages), default=0)):
            page = [onset for p in pages if p for onset in p[min(k, len(p) - 1)]]
            fits.append((*align(ours, page), ours, page))
        return max(fits, key=lambda f: f[0]) if fits else None

    upper, lower, both = fit(PARTS[:2]), fit(PARTS[2:]), fit(PARTS)
    if not both:
        return ["the page could not be read"]
    split = (upper[0] + lower[0]) / (len(upper[2]) + len(lower[2]))
    found = []
    for label, (_, pairs, ours, page) in (
        [("SATB", both)] if both[0] / len(both[2]) > max(split, 0) else [("SA", upper), ("TB", lower)]
    ):
        rows = [
            [None if i is None else ours[i][0], set(ours[i][1]) if i is not None else set(), set(page[j][0]) if j is not None else set()]
            for i, j in pairs
        ]
        join_ties(rows)
        beat = 0
        for at, a, b in rows:
            beat = beat if at is None else at
            same_pitches = {m for m, _ in a} == {m for m, _ in b}
            false_triplet = same_pitches and any(abs(q * 3 - round(q * 3)) < 0.01 and q % 0.125 > 0.001 for _, q in b)
            if a == b or false_triplet:
                continue
            if a and a < b:
                # Notes no voice sings belong in the song's accompaniment.
                missing = {(m, q) for m, q in b - a if m not in sounding(song, beat)}
                if missing:
                    found.append(f"{label} beat {beat:g}: nobody plays {show(missing)}")
                continue
            found.append(f"{label} beat {beat:g}: ours {show(a)}, page {show(b)}")
    return found


def compare_unison(song, pages):
    """Unison verses print the tune on its own staff above a keyboard part, which holds the tune too."""
    tune = {"beat_unit": song["beat_unit"], "parts": {"Tune": song["parts"]["Soprano"]}}
    played = {**tune, "parts": {**tune["parts"], **{f"Key {i}": [n] for i, n in enumerate(song["accompaniment"] or [])}}}
    found = []
    for label, ours in (("tune", tune), ("keyboard", played)):
        onsets, fits = song_onsets(ours, ours["parts"]), []
        for k in range(max((len(p) for p in pages), default=0)):
            # Two hands may print one key twice: the longer note counts.
            page = [({(m, q) for m, q in notes if q == max(r for n, r in notes if n == m)}, slurs)
                    for p in pages if p for notes, slurs in p[min(k, len(p) - 1)]]
            fits.append((*align(onsets, page), page))
        if not fits:
            return ["the page could not be read"]
        _, pairs, page = max(fits, key=lambda f: f[0])
        rows = [[None if i is None else onsets[i][0], set(onsets[i][1]) if i is not None else set(),
                 set(page[j][0]) if j is not None else set()] for i, j in pairs]
        join_ties(rows)
        beat = 0
        for at, a, b in rows:
            beat = beat if at is None else at
            # A key the page strikes again while a voice or the other hand holds it is not a difference.
            again = {(m, q) for m, q in b - a if m in sounding(song, beat)} if a <= b else set()
            # The men sing the tune an octave down, so those keys are theirs.
            if a != b - again:
                found.append(f"{label} beat {beat:g}: ours {show(a)}, page {show(b)}")
    return found

def verse_songs(song):
    """[(label, song with the notes of those verses)]"""
    own = song.get("verse_music") or []
    return [("", song)] + [(f"verse {' '.join(map(str, m['verses']))}, ", {**song, **m}) for m in own]

def check(song, pages):
    found = []
    for label, music in verse_songs(song):
        tunes = [[(n["start_beat"], n["midi"] % 12) for n in music["parts"][p]] for p in PARTS]
        unison = all(t == tunes[0] for t in tunes)
        found += [label + d for d in (compare_unison if unison else compare)(music, pages)]
    return found

def main():
    root = pathlib.Path(sys.argv[1]).resolve()
    manifest = json.loads((root / "manifest.json").read_text())
    accept_file = root / "page-accept.json"
    accepted = json.loads(accept_file.read_text()) if accept_file.exists() else {}
    report, open_count = {}, 0
    for entry in manifest["songs"]:
        slug, file = entry["slug"], root / entry["file"]
        reasons = accepted.get(slug, {})
        still_open = []
        if not (isinstance(reasons, str) and reasons.strip()):
            pages = [read_page(root / p["file"]) for p in manifest["pages"] if slug in (p.get("songSlugs") or [])]
            differences = check(json.loads(file.read_text()), pages)
            still_open = [d for d in differences if not reasons.get(d, "").strip()]
        report[slug] = {"sha256": hashlib.sha256(file.read_bytes()).hexdigest(), "open": still_open}
        open_count += len(still_open)
        print(f"{'OK  ' if not still_open else 'LOOK'} {slug}")
        for d in still_open:
            print(f"     {d}")
    (root / "page-check.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"{open_count} difference(s) to look at")
    return 1 if open_count else 0


if __name__ == "__main__":
    sys.exit(main())
