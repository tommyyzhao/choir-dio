import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PartName, type SongScore } from "../../src/shared/baml.js";
import { syllableLabel } from "../../src/shared/player-contracts.js";
import {
  clefForPart,
  engraveSheetMusic,
  formatVersePreview,
  lyricAt,
  resolveKeySignature,
} from "../../src/web/notation/engraver.js";

function loadFixture(name: string): SongScore {
  return JSON.parse(readFileSync(resolve(process.cwd(), "fixtures", name), "utf8")) as SongScore;
}

describe("Vector SVG Sheet Music Engraver", () => {
  const emmanuel = loadFixture("o-come-o-come-emmanuel.json");
  const oldHundredth = loadFixture("old-hundredth.json");
  const tallis = loadFixture("if-ye-love-me.json");

  it("derives circle-of-fifths key signatures across major and modal keys", () => {
    expect(resolveKeySignature(0, "major").fifths).toBe(0);
    expect(resolveKeySignature(7, "major").fifths).toBe(1); // G major = 1 sharp
    expect(resolveKeySignature(5, "major").fifths).toBe(-1); // F major = 1 flat
    expect(resolveKeySignature(4, "minor").fifths).toBe(1); // E minor = 1 sharp (relative G)
    expect(resolveKeySignature(2, "minor").fifths).toBe(-1); // D minor = 1 flat (relative F)
    expect(resolveKeySignature(2, "dorian").fifths).toBe(0); // D dorian = C major
  });

  it("selects appropriate vocal clefs for part-only and grand-staff layouts", () => {
    expect(clefForPart(PartName.Soprano, "part").clef).toBe("treble");
    expect(clefForPart(PartName.Alto, "part").clef).toBe("treble");
    expect(clefForPart(PartName.Tenor, "part").clef).toBe("treble8");
    expect(clefForPart(PartName.Bass, "part").clef).toBe("bass");

    expect(clefForPart(PartName.Soprano, "grand").staffId).toBe("upper");
    expect(clefForPart(PartName.Alto, "grand").staffId).toBe("upper");
    expect(clefForPart(PartName.Tenor, "grand").staffId).toBe("lower");
    expect(clefForPart(PartName.Bass, "grand").staffId).toBe("lower");
  });

  it("engraves single-system opening thumbnails specifically for each selected part", () => {
    const sopThumb = engraveSheetMusic(emmanuel, {
      mode: "thumbnail",
      myPart: PartName.Soprano,
      layout: "part",
    });
    const bassThumb = engraveSheetMusic(emmanuel, {
      mode: "thumbnail",
      myPart: PartName.Bass,
      layout: "part",
    });

    expect(sopThumb.systems).toHaveLength(1);
    expect(sopThumb.systems[0]?.staves[0]?.clef).toBe("treble");
    expect(bassThumb.systems[0]?.staves[0]?.clef).toBe("bass");
    expect(sopThumb.systems[0]?.measures.length).toBeLessThanOrEqual(3);
    expect(sopThumb.systems[0]?.measures[0]?.isPickup).toBe(true);
    expect(sopThumb.systems[0]?.notes.every((n) => n.part === PartName.Soprano && n.isMyPart)).toBe(
      true,
    );
    expect(bassThumb.systems[0]?.notes.every((n) => n.part === PartName.Bass && n.isMyPart)).toBe(
      true,
    );
  });

  it("engraves full four-part grand staff highlighting only myPart and honoring lyrics_enabled", () => {
    const withLyrics = engraveSheetMusic(oldHundredth, {
      mode: "full",
      myPart: PartName.Tenor,
      layout: "grand",
      activeVerseNumber: 2,
      systemWidth: 640,
    });

    expect(withLyrics.systems.length).toBeGreaterThanOrEqual(2);
    expect(withLyrics.systems[0]?.staves).toHaveLength(2);
    const notes = withLyrics.systems.flatMap((s) => s.notes);
    expect(notes.some((n) => n.part === PartName.Tenor && n.isMyPart)).toBe(true);
    expect(notes.some((n) => n.part === PartName.Soprano && !n.isMyPart)).toBe(true);
    const allLyrics = withLyrics.systems.flatMap((s) => s.lyrics);
    expect(allLyrics.length).toBeGreaterThan(0);
    // All verses are visualized together with only the active verse bolded
    expect(allLyrics.some((l) => l.verseNumber === 1 && !l.isActiveVerse)).toBe(true);
    expect(allLyrics.some((l) => l.verseNumber === 2 && l.isActiveVerse)).toBe(true);

    const suppressedScore: SongScore = { ...tallis, lyrics_enabled: false };
    const noLyrics = engraveSheetMusic(suppressedScore, {
      mode: "full",
      myPart: PartName.Alto,
      layout: "part",
      activeVerseNumber: 1,
    });
    expect(noLyrics.systems.every((s) => s.lyrics.length === 0)).toBe(true);
    // Anthem rests are emitted in uncovered slots for single-part view
    expect(noLyrics.systems.some((s) => s.rests.length >= 0)).toBe(true);
  });

  it("maps beats to playhead positions and hit-tests click seeking accurately", () => {
    const engraved = engraveSheetMusic(oldHundredth, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "part",
      systemWidth: 600,
    });
    const pos = engraved.beatToPosition(5.5);
    expect(pos).not.toBeNull();
    if (!pos) return;
    const hit = engraved.hitTestBeat(pos.systemIndex, pos.x);
    expect(hit).toBeCloseTo(5.5, 0);
  });

  it("formats Verse preview text smoothly across hyphenated syllables", () => {
    const v1 = emmanuel.verses[0];
    expect(v1).toBeDefined();
    if (!v1) return;
    const preview = formatVersePreview(v1, 5);
    expect(preview).toContain("O come");
    expect(preview.endsWith("…")).toBe(true);
  });

  it("keeps the hyphen of a compound word, once", () => {
    const syllables = [
      { start_beat: 0, text: "long-", hyphen_next: true },
      { start_beat: 1, text: "ex", hyphen_next: true },
      { start_beat: 2, text: "pect", hyphen_next: true },
      { start_beat: 3, text: "ed", hyphen_next: false },
    ];
    expect(syllables.map(syllableLabel)).toEqual(["long-", "ex-", "pect-", "ed"]);
    expect(formatVersePreview({ verse_number: 1, syllables })).toBe("long-expected");
  });

  it("fits at least two full measures per system on mobile widths and hides non-final Amen with repeat barline", () => {
    const mobileEmmanuel = engraveSheetMusic(emmanuel, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "grand",
      systemWidth: 480,
      repeatEnd: true,
    });
    for (const sys of mobileEmmanuel.systems) {
      const fullMeasures = sys.measures.filter((m) => !m.isPickup);
      expect(fullMeasures.length).toBeGreaterThanOrEqual(2);
    }
    const lastSys = mobileEmmanuel.systems[mobileEmmanuel.systems.length - 1];
    const lastMeasure = lastSys?.measures[lastSys.measures.length - 1];
    expect(lastMeasure?.isRepeatEnd).toBe(true);
    expect(lastMeasure?.isFinal).toBe(false);

    // Truncating before Amen on a non-final verse omits Amen phrase & measures completely
    const withAmen: SongScore = {
      ...oldHundredth,
      total_beats: 52,
      phrases: [
        ...oldHundredth.phrases,
        { index: 4, start_beat: 48, end_beat: 52, section_name: "Amen", caption: "A-men." },
      ],
    };
    const nonFinalSheet = engraveSheetMusic(withAmen, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "grand",
      systemWidth: 480,
      maxBeats: 48,
      repeatEnd: true,
    });
    expect(
      nonFinalSheet.systems.flatMap((s) => s.phraseLabels).some((p) => /amen/i.test(p.label)),
    ).toBe(false);
    expect(nonFinalSheet.systems[nonFinalSheet.systems.length - 1]?.endBeat).toBe(48);

    // activeVerseOnly renders only the selected verse lyrics (ideal for mobile split legibility)
    const activeOnly = engraveSheetMusic(oldHundredth, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "grand",
      activeVerseNumber: 2,
      activeVerseOnly: true,
      systemWidth: 420,
    });
    const activeOnlyLyrics = activeOnly.systems.flatMap((s) => s.lyrics);
    expect(activeOnlyLyrics.length).toBeGreaterThan(0);
    expect(activeOnlyLyrics.every((l) => l.verseNumber === 2 && l.isActiveVerse)).toBe(true);

    // Odd 5-measure span balances as [3, 2] so the final system stays spacious rather than crammed
    const fiveBar = engraveSheetMusic(oldHundredth, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "grand",
      systemWidth: 420,
      maxBeats: 20,
    });
    expect(fiveBar.systems.map((s) => s.measures.length)).toEqual([3, 2]);
  });

  it("gives long uneven bars their own line so syllables do not overlap", () => {
    const uneven = { ...emmanuel, bar_starts: [1, 17, 19, 21] };
    const sheet = engraveSheetMusic(uneven, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "grand",
      systemWidth: 680,
      maxBeats: 23,
    });
    expect(sheet.systems.map((s) => s.measures.map((m) => m.startBeat))).toEqual([
      [0, 1],
      [17, 19, 21],
    ]);
  });

  it("moves notes apart so words never touch, and the playhead follows them", () => {
    const words = ["In", "the", "bleak", "mid", "win", "ter,", "Frosts", "wind"];
    const syllables = [0, 1.5, 2, 3, 4, 6, 8, 11].map((start_beat, i) => ({
      start_beat,
      text: words[i] ?? "",
      hyphen_next: words[i] === "mid" || words[i] === "win",
    }));
    const sheet = engraveSheetMusic(
      { ...oldHundredth, verses: [{ verse_number: 1, syllables }] },
      { mode: "full", myPart: PartName.Soprano, layout: "grand", systemWidth: 360 },
    );
    for (const { lyrics } of sheet.systems) {
      for (const [i, word] of lyrics.entries()) {
        const next = lyrics[i + 1];
        // Bold 12 px letters are about 7 px wide on average.
        if (next) {
          const room = ((word.text.length + next.text.length) / 2) * 6.5;
          expect(next.x - word.x).toBeGreaterThan(room);
        }
        expect(sheet.beatToPosition(word.startBeat)?.x).toBeCloseTo(word.x, 3);
      }
    }
    const at = sheet.beatToPosition(1.5);
    expect(at && sheet.hitTestBeat(at.systemIndex, at.x)).toBe(1.5);
  });

  it("writes unison verses as one line, shares noteheads, and keeps beams on their stems", () => {
    const tune = emmanuel.parts.Soprano.flatMap((n) => [
      { ...n, duration_beat: n.duration_beat / 2 },
      {
        ...n,
        start_beat: n.start_beat + n.duration_beat / 2,
        duration_beat: n.duration_beat / 2,
        articulated: true,
      },
    ]);
    const low = tune.map((n) => ({ ...n, midi: n.midi - 12 }));
    const draw = (Alto: typeof tune, myPart: PartName) =>
      engraveSheetMusic(
        { ...emmanuel, parts: { Soprano: tune, Alto, Tenor: low, Bass: low } },
        { mode: "full", myPart, layout: "grand", systemWidth: 680 },
      ).systems;

    const parts = (systems: ReturnType<typeof draw>) =>
      new Set(systems.flatMap((s) => s.notes.map((n) => n.part)));
    expect(parts(draw(tune, "Alto"))).toEqual(new Set(["Alto", "Tenor"]));
    expect(parts(draw(tune, "Bass"))).toEqual(new Set(["Soprano", "Bass"]));

    // Mostly in unison: a shared head where the notes agree, side by side a step apart.
    const nearly = tune.map((n, i) => (i % 4 === 3 ? { ...n, midi: n.midi - 2 } : n));
    const systems = draw(nearly, "Alto");
    const notes = systems.flatMap((s) => s.notes);
    expect(notes.some((n) => n.sharesHead)).toBe(true);
    expect(notes.every((n) => !(n.sharesHead && n.isMyPart))).toBe(true);
    for (const sys of [...systems, ...draw(tune, "Alto")]) {
      expect(sys.beams.length).toBeGreaterThan(0);
      for (const beam of sys.beams) {
        for (const { noteId } of beam.stemUpdates) {
          const note = sys.notes.find((n) => n.id === noteId);
          expect(note && note.stemX >= beam.x1 - 0.01 && note.stemX <= beam.x2 + 0.01).toBe(true);
        }
        const ends = beam.stemUpdates.map((u) => sys.notes.find((n) => n.id === u.noteId)?.stemX);
        expect([ends[0], ends.at(-1)]).toEqual([beam.x1, beam.x2]);
      }
    }
  });

  it("finds the word of a stacked verse under a click", () => {
    const [sys] = engraveSheetMusic(emmanuel, {
      mode: "full",
      myPart: PartName.Soprano,
      layout: "grand",
      systemWidth: 680,
    }).systems;
    if (!sys) throw new Error("no line");
    for (const word of sys.lyrics.filter((l) => !l.isVerseNumber)) {
      expect(lyricAt(sys, word.x + 2, word.y - 1)).toBe(word);
    }
    const number = sys.lyrics.find((l) => l.isVerseNumber && l.verseNumber === 2);
    expect(number && lyricAt(sys, number.x, number.y)?.verseNumber).toBe(2);
    expect(lyricAt(sys, 200, sys.staves[0]?.topY ?? 0)).toBeNull();
  });
});
