import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { PartName, SongScore } from "../../shared/baml.js";
import type { LoopRange } from "../../shared/player-contracts.js";
import { findAmenCodaStartBeat } from "../audio/engine.js";
import {
  beatToX,
  type ClefKind,
  type EngravedNote,
  type EngravedRest,
  type EngravedSheet,
  type EngravedStaff,
  type EngravedSystem,
  engraveSheetMusic,
  type KeySignatureSpec,
  lyricAt,
  type NotationLayout,
} from "../notation/engraver.js";
import { getActivePalette, getPartColors, type PartPaletteScheme } from "../theme/palettes.js";
import type { IconFamily } from "../theme/styles.js";

const COLOR_INK = "var(--sheet-ink, #1B2330)";
const COLOR_HARMONY = "var(--sheet-harmony, #6E7B8C)";
const COLOR_STAFF = "var(--sheet-staff, #8E99A8)";
const COLOR_BARLINE = "var(--sheet-barline, #5F6B7A)";
const COLOR_GOLD = "var(--sheet-gold, #8E6E33)";
const COLOR_PAPER = "var(--sheet-paper, #FFFFFF)";

function renderClef(clef: ClefKind, x: number, staff: EngravedStaff, stepGap: number) {
  const ls = stepGap * 2;
  if (clef === "bass") {
    const fY = staff.lineYs[3];
    const r = Math.max(2.1, stepGap * 0.62);
    const dotR = Math.max(1.1, stepGap * 0.3);
    const topCurve = staff.lineYs[4] - stepGap * 0.2;
    const botY = staff.lineYs[0] + stepGap * 0.3;
    return (
      <g stroke={COLOR_INK} fill="none" stroke-linecap="round">
        <circle cx={x + r * 1.1} cy={fY} r={r} fill={COLOR_INK} stroke="none" />
        <path
          d={`M ${x + 0.5} ${fY} C ${x - 1} ${topCurve - 2}, ${x + ls * 1.45} ${topCurve - 2}, ${x + ls * 1.35} ${fY + stepGap * 0.4} C ${x + ls * 1.25} ${botY - 2}, ${x + 2} ${botY}, ${x} ${botY + 1}`}
          stroke-width={Math.max(1.5, stepGap * 0.44)}
        />
        <circle
          cx={x + ls * 1.78}
          cy={fY - stepGap * 0.75}
          r={dotR}
          fill={COLOR_INK}
          stroke="none"
        />
        <circle
          cx={x + ls * 1.78}
          cy={fY + stepGap * 0.75}
          r={dotR}
          fill={COLOR_INK}
          stroke="none"
        />
      </g>
    );
  }

  // Stylized vector G-clef centered cleanly on G4 (staff.lineYs[1])
  const gY = staff.lineYs[1];
  const scale = ls / 8.4;
  const tx = x;
  const ty = gY - 29.5 * scale;
  return (
    <g transform={`translate(${tx}, ${ty}) scale(${scale})`} fill="none" stroke={COLOR_INK}>
      <path
        d="M 9.6 29.6 C 5.8 29.6, 3.6 26.8, 4.2 23.2 C 4.9 19.2, 10.6 18.4, 13.0 21.8 C 15.2 25.0, 12.2 29.8, 8.2 29.6 C 3.4 29.2, 1.4 24.4, 2.8 19.2 C 4.6 12.6, 13.4 8.6, 12.6 2.8 C 12.1 0.2, 9.2 0.2, 8.6 3.0 L 8.2 38.0 C 8.0 41.0, 5.2 42.2, 3.4 40.6 C 2.0 39.2, 2.8 36.8, 5.0 37.0"
        stroke-width="2.1"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
      <circle cx="5.2" cy="39.4" r="1.9" fill={COLOR_INK} stroke="none" />
      {clef === "treble8" && (
        <text
          x="7.5"
          y="50.5"
          text-anchor="middle"
          font-size="9.5"
          font-weight="700"
          font-family="Georgia, serif"
          fill={COLOR_INK}
          stroke="none"
        >
          8
        </text>
      )}
    </g>
  );
}

function renderAccidental(
  kind: "sharp" | "flat" | "natural",
  x: number,
  y: number,
  stepGap: number,
  color: string,
) {
  const s = stepGap;
  if (kind === "sharp") {
    return (
      <g stroke={color} stroke-width={Math.max(1, s * 0.25)} stroke-linecap="round">
        <line x1={x - s * 0.42} y1={y - s * 1.45} x2={x - s * 0.42} y2={y + s * 1.45} />
        <line x1={x + s * 0.42} y1={y - s * 1.65} x2={x + s * 0.42} y2={y + s * 1.25} />
        <line
          x1={x - s * 0.9}
          y1={y - s * 0.35}
          x2={x + s * 0.9}
          y2={y - s * 0.65}
          stroke-width={Math.max(1.3, s * 0.38)}
        />
        <line
          x1={x - s * 0.9}
          y1={y + s * 0.65}
          x2={x + s * 0.9}
          y2={y + s * 0.35}
          stroke-width={Math.max(1.3, s * 0.38)}
        />
      </g>
    );
  }
  if (kind === "flat") {
    return (
      <path
        d={`M ${x - s * 0.42} ${y - s * 1.95} L ${x - s * 0.42} ${y + s * 0.72} C ${x + s * 0.85} ${y + s * 0.45}, ${x + s * 0.85} ${y - s * 0.72}, ${x - s * 0.42} ${y - s * 0.12}`}
        fill="none"
        stroke={color}
        stroke-width={Math.max(1.15, s * 0.28)}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    );
  }
  return (
    <g stroke={color} stroke-width={Math.max(1, s * 0.25)} stroke-linecap="round">
      <line x1={x - s * 0.4} y1={y - s * 1.5} x2={x - s * 0.4} y2={y + s * 0.6} />
      <line x1={x + s * 0.4} y1={y - s * 0.6} x2={x + s * 0.4} y2={y + s * 1.5} />
      <line
        x1={x - s * 0.4}
        y1={y - s * 0.55}
        x2={x + s * 0.4}
        y2={y - s * 0.75}
        stroke-width={Math.max(1.3, s * 0.36)}
      />
      <line
        x1={x - s * 0.4}
        y1={y + s * 0.65}
        x2={x + s * 0.4}
        y2={y + s * 0.45}
        stroke-width={Math.max(1.3, s * 0.36)}
      />
    </g>
  );
}

function renderKeySignature(
  keySig: KeySignatureSpec,
  staff: EngravedStaff,
  startX: number,
  stepGap: number,
  spacingPx: number,
) {
  if (keySig.symbol === "none") return null;
  const steps = staff.clef === "bass" ? keySig.bassSteps : keySig.trebleSteps;
  const items: ComponentChildren[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step === undefined) continue;
    const y = staff.bottomY - (step - staff.bottomStep) * stepGap;
    items.push(
      <g key={`${staff.id}-ks-${i}`}>
        {renderAccidental(keySig.symbol, startX + i * spacingPx, y, stepGap, COLOR_INK)}
      </g>,
    );
  }
  return <>{items}</>;
}

function renderRest(rest: EngravedRest, stepGap: number) {
  const s = stepGap;
  if (rest.rhythm === "whole") {
    return (
      <rect
        x={rest.x - s * 0.9}
        y={rest.y}
        width={s * 1.8}
        height={s * 0.75}
        fill={COLOR_BARLINE}
      />
    );
  }
  if (rest.rhythm === "half") {
    return (
      <rect
        x={rest.x - s * 0.9}
        y={rest.y - s * 0.75}
        width={s * 1.8}
        height={s * 0.75}
        fill={COLOR_BARLINE}
      />
    );
  }
  if (rest.rhythm === "quarter") {
    return (
      <path
        d={`M ${rest.x - s * 0.3} ${rest.y - s * 1.6} L ${rest.x + s * 0.45} ${rest.y - s * 0.6} L ${rest.x - s * 0.4} ${rest.y + s * 0.3} L ${rest.x + s * 0.4} ${rest.y + s * 1.2} C ${rest.x - s * 0.4} ${rest.y + s * 1.2}, ${rest.x - s * 0.3} ${rest.y + s * 2.0}, ${rest.x + s * 0.25} ${rest.y + s * 2.2}`}
        fill="none"
        stroke={COLOR_BARLINE}
        stroke-width={Math.max(1.3, s * 0.34)}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    );
  }
  return (
    <g stroke={COLOR_BARLINE} fill={COLOR_BARLINE}>
      <circle cx={rest.x - s * 0.35} cy={rest.y - s * 0.4} r={s * 0.38} />
      <path
        d={`M ${rest.x - s * 0.3} ${rest.y - s * 0.3} Q ${rest.x + s * 0.4} ${rest.y - s * 0.1}, ${rest.x + s * 0.45} ${rest.y - s * 0.7} L ${rest.x - s * 0.15} ${rest.y + s * 1.6}`}
        fill="none"
        stroke-width={Math.max(1.2, s * 0.28)}
        stroke-linecap="round"
      />
    </g>
  );
}

function renderNote(
  note: EngravedNote,
  stepGap: number,
  activeBeat: number | null,
  showAllVoicesHighlight: boolean,
  scheme: PartPaletteScheme,
) {
  const rx = stepGap * 1.18;
  const ry = stepGap * 0.88;
  const isPlayingNow =
    activeBeat !== null &&
    note.isMyPart &&
    activeBeat >= note.startBeat - 0.02 &&
    activeBeat < note.endBeat + 0.02;

  const partTokens = getPartColors(note.part, scheme);
  const baseColor = partTokens.main;
  const strokeWidth = note.isMyPart ? 1.45 : 1.05;
  const fillHollow = note.rhythm === "whole" || note.rhythm === "half";

  return (
    <g key={note.id} opacity={note.isMyPart || !showAllVoicesHighlight ? 1 : 0.42}>
      {/* Active note halo */}
      {isPlayingNow && (
        <>
          <ellipse
            cx={note.x}
            cy={note.y}
            rx={rx + 6.5}
            ry={ry + 6.5}
            fill={partTokens.soft}
            opacity="0.65"
          />
          <ellipse cx={note.x} cy={note.y} rx={rx + 3.8} ry={ry + 3.8} fill={partTokens.soft} />
        </>
      )}

      {!note.sharesHead && (
        <>
          {/* Ledger lines */}
          {note.ledgerYs.map((ly) => (
            <line
              key={`${note.id}-l-${ly}`}
              x1={note.x - rx * 1.55}
              y1={ly}
              x2={note.x + rx * 1.55}
              y2={ly}
              stroke={COLOR_STAFF}
              stroke-width={1}
            />
          ))}

          {/* Accidental left of notehead */}
          {note.accidental &&
            renderAccidental(note.accidental, note.x - rx * 2.1, note.y, stepGap, baseColor)}

          {/* Notehead */}
          <ellipse
            cx={note.x}
            cy={note.y}
            rx={rx}
            ry={ry}
            transform={`rotate(-18 ${note.x} ${note.y})`}
            fill={fillHollow ? COLOR_PAPER : baseColor}
            stroke={baseColor}
            stroke-width={fillHollow ? 1.7 : 0.6}
          />

          {/* Augmentation dot */}
          {note.dotted && (
            <circle
              cx={note.x + rx * 1.65}
              cy={note.y - stepGap * 0.35}
              r={Math.max(1.3, stepGap * 0.35)}
              fill={baseColor}
            />
          )}
        </>
      )}

      {/* Stem */}
      {note.rhythm !== "whole" && (
        <line
          x1={note.stemX}
          y1={note.stemY1}
          x2={note.stemX}
          y2={note.stemY2}
          stroke={baseColor}
          stroke-width={strokeWidth}
          stroke-linecap="round"
        />
      )}

      {/* Flag for unbeamed eighth/sixteenth */}
      {!note.beamed && note.flagCount > 0 && note.rhythm !== "whole" && (
        <path
          d={
            note.stemUp
              ? `M ${note.stemX} ${note.stemY2} C ${note.stemX + 6} ${note.stemY2 + 4}, ${note.stemX + 6.5} ${note.stemY2 + 11}, ${note.stemX + 2.5} ${note.stemY2 + 15}`
              : `M ${note.stemX} ${note.stemY2} C ${note.stemX + 6} ${note.stemY2 - 4}, ${note.stemX + 6.5} ${note.stemY2 - 11}, ${note.stemX + 2.5} ${note.stemY2 - 15}`
          }
          fill="none"
          stroke={baseColor}
          stroke-width={strokeWidth * 1.15}
          stroke-linecap="round"
        />
      )}
    </g>
  );
}

function renderSystemSvgContent(
  sys: EngravedSystem,
  keySig: KeySignatureSpec,
  beatsPerMeasure: number,
  beatUnit: number,
  stepGap: number,
  layout: NotationLayout,
  myPart: PartName,
  scheme: PartPaletteScheme,
  isThumbnail: boolean,
  activeBeat: number | null,
  loop: LoopRange | null,
) {
  const firstStaff = sys.staves[0];
  const lastStaff = sys.staves[sys.staves.length - 1];
  const topStaffY = firstStaff?.topY ?? sys.y;
  const botStaffY = lastStaff?.bottomY ?? sys.y + 40;
  const accSpacing = isThumbnail ? 6.5 : 8.5;
  const myColors = getPartColors(myPart, scheme);

  return (
    <g key={`sys-${sys.index}`}>
      {/* Phrase / section markings */}
      {sys.phraseLabels.map((pl) => (
        <text
          key={`${sys.index}-ph-${pl.x}-${pl.label}`}
          x={pl.x}
          y={pl.y}
          font-size="9.5"
          font-weight="700"
          fill={COLOR_GOLD}
          letter-spacing="0.03em"
        >
          {pl.label.toUpperCase()}
        </text>
      ))}

      {/* Active phrase loop shading in this system */}
      {loop &&
        loop.endBeat > sys.startBeat &&
        loop.startBeat < sys.endBeat &&
        sys.measures.map((m) => {
          const overlapStart = Math.max(m.startBeat, loop.startBeat);
          const overlapEnd = Math.min(m.endBeat, loop.endBeat);
          if (overlapEnd <= overlapStart) return null;
          const x0 = beatToX(m, overlapStart);
          const x1 = beatToX(m, overlapEnd);
          return (
            <rect
              key={`loop-${m.measureNumber}`}
              x={x0 - 3}
              y={topStaffY - 6}
              width={Math.max(4, x1 - x0 + 6)}
              height={botStaffY - topStaffY + 12}
              rx={4}
              fill="rgba(142, 110, 51, 0.11)"
            />
          );
        })}

      {/* Grand staff curly brace & left connecting barline */}
      {layout === "grand" && sys.staves.length === 2 && (
        <path
          d={`M ${sys.leftX - 3} ${topStaffY} C ${sys.leftX - 11} ${(topStaffY + botStaffY) * 0.5 - 12}, ${sys.leftX - 5} ${(topStaffY + botStaffY) * 0.5 - 2}, ${sys.leftX - 12} ${(topStaffY + botStaffY) * 0.5} C ${sys.leftX - 5} ${(topStaffY + botStaffY) * 0.5 + 2}, ${sys.leftX - 11} ${(topStaffY + botStaffY) * 0.5 + 12}, ${sys.leftX - 3} ${botStaffY}`}
          fill="none"
          stroke={COLOR_INK}
          stroke-width="1.6"
        />
      )}
      <line
        x1={sys.leftX}
        y1={topStaffY}
        x2={sys.leftX}
        y2={botStaffY}
        stroke={COLOR_BARLINE}
        stroke-width="1.2"
      />

      {/* Staves: 5 horizontal lines, clef, key sig, optional time sig */}
      {sys.staves.map((staff) => (
        <g key={`${sys.index}-${staff.id}`}>
          {staff.lineYs.map((ly) => (
            <line
              key={`${staff.id}-ln-${ly}`}
              x1={sys.leftX}
              y1={ly}
              x2={sys.rightX}
              y2={ly}
              stroke={COLOR_STAFF}
              stroke-width="0.95"
            />
          ))}
          {renderClef(staff.clef, sys.clefX, staff, stepGap)}
          {renderKeySignature(keySig, staff, sys.keySigX, stepGap, accSpacing)}
          {sys.showTimeSig && (
            <g fill={COLOR_INK} font-family="Georgia, serif" font-weight="700" text-anchor="middle">
              <text
                x={sys.timeSigX + 4}
                y={staff.lineYs[2] - stepGap * 0.35}
                font-size={isThumbnail ? 12 : 14}
              >
                {beatsPerMeasure}
              </text>
              <text
                x={sys.timeSigX + 4}
                y={staff.lineYs[0] - stepGap * 0.25}
                font-size={isThumbnail ? 12 : 14}
              >
                {beatUnit}
              </text>
            </g>
          )}
        </g>
      ))}

      {/* Measure barlines & bar numbers */}
      {sys.measures.map((m) => (
        <g key={`${sys.index}-m-${m.measureNumber}`}>
          {!isThumbnail && !m.isPickup && m.measureNumber > 1 && (
            <text
              x={m.x0}
              y={topStaffY - 3}
              text-anchor="middle"
              font-size="8.5"
              font-weight="600"
              fill={COLOR_HARMONY}
            >
              {m.measureNumber}
            </text>
          )}
          {m.isFinal || m.isRepeatEnd ? (
            <>
              {m.isRepeatEnd &&
                sys.staves.map((staff) => (
                  <g key={`${sys.index}-rep-${m.measureNumber}-${staff.id}`} fill={COLOR_INK}>
                    <circle cx={m.x1 - 8.5} cy={staff.lineYs[2] - stepGap} r="1.55" />
                    <circle cx={m.x1 - 8.5} cy={staff.lineYs[2] + stepGap} r="1.55" />
                  </g>
                ))}
              <line
                x1={m.x1 - 4}
                y1={topStaffY}
                x2={m.x1 - 4}
                y2={botStaffY}
                stroke={COLOR_BARLINE}
                stroke-width="1"
              />
              <line
                x1={m.x1}
                y1={topStaffY}
                x2={m.x1}
                y2={botStaffY}
                stroke={COLOR_INK}
                stroke-width="2.6"
              />
            </>
          ) : (
            <line
              x1={m.x1}
              y1={topStaffY}
              x2={m.x1}
              y2={botStaffY}
              stroke={COLOR_BARLINE}
              stroke-width="1"
            />
          )}
        </g>
      ))}

      {/* Rests */}
      {sys.rests.map((r, idx) => (
        <g key={`${sys.index}-r-${idx}`}>{renderRest(r, stepGap)}</g>
      ))}

      {/* Beams */}
      {sys.beams.map((beam, idx) => {
        const color = getPartColors(beam.part, scheme).main;
        const thick = Math.max(2.6, stepGap * 0.72);
        const dir = beam.y1 > sys.y + sys.height * 0.45 ? -1 : 1;
        return (
          <g key={`${sys.index}-b-${idx}`} opacity={beam.isMyPart || layout === "part" ? 1 : 0.42}>
            <line
              x1={beam.x1}
              y1={beam.y1}
              x2={beam.x2}
              y2={beam.y2}
              stroke={color}
              stroke-width={thick}
              stroke-linecap="butt"
            />
            {beam.beamCount === 2 && (
              <line
                x1={beam.x1}
                y1={beam.y1 + dir * (thick + 1.5)}
                x2={beam.x2}
                y2={beam.y2 + dir * (thick + 1.5)}
                stroke={color}
                stroke-width={thick * 0.8}
                stroke-linecap="butt"
              />
            )}
          </g>
        );
      })}

      {/* Ties */}
      {sys.ties.map((tie, idx) => {
        const mx = (tie.x1 + tie.x2) * 0.5;
        const curveY = tie.y1 + (tie.above ? -8 : 8);
        return (
          <path
            key={`${sys.index}-tie-${idx}`}
            d={`M ${tie.x1} ${tie.y1} Q ${mx} ${curveY}, ${tie.x2} ${tie.y2}`}
            fill="none"
            stroke={getPartColors(tie.part, scheme).main}
            stroke-width="1.3"
            opacity={tie.isMyPart ? 1 : 0.42}
          />
        );
      })}

      {/* Notes: draw harmony first, then highlight myPart cleanly on top */}
      {sys.notes
        .filter((n) => !n.isMyPart)
        .map((note) => renderNote(note, stepGap, activeBeat, layout === "grand", scheme))}
      {sys.notes
        .filter((n) => n.isMyPart)
        .map((note) => renderNote(note, stepGap, activeBeat, layout === "grand", scheme))}

      {/* All verses stacked tightly beneath the staff; active verse is bolded */}
      {[...new Set(sys.lyrics.map((l) => l.verseNumber))].map((verse) => (
        <g key={`${sys.index}-verse-${verse}`} class="sheet-verse">
          {sys.lyrics
            .filter((l) => l.verseNumber === verse)
            .map((lyr, idx) => {
              const isCurrent =
                !lyr.isVerseNumber &&
                lyr.isActiveVerse &&
                activeBeat !== null &&
                activeBeat >= lyr.startBeat - 0.02 &&
                activeBeat < lyr.endBeat + 0.02;
              return (
                <text
                  key={`${sys.index}-v${lyr.verseNumber}-lyr-${idx}-${lyr.startBeat}`}
                  x={lyr.x}
                  y={lyr.y}
                  text-anchor={lyr.isVerseNumber ? "end" : "middle"}
                  font-size={lyr.isVerseNumber ? "10.5" : "12"}
                  font-weight={lyr.isActiveVerse ? "700" : "400"}
                  opacity={lyr.isActiveVerse ? "1" : "0.72"}
                  fill={isCurrent ? myColors.main : lyr.isActiveVerse ? COLOR_INK : COLOR_HARMONY}
                  data-verse={lyr.verseNumber}
                  data-active-verse={lyr.isActiveVerse ? "true" : "false"}
                >
                  {lyr.text}
                </text>
              );
            })}
        </g>
      ))}
    </g>
  );
}

export interface SheetMusicThumbnailProps {
  score: SongScore | null;
  part: PartName;
  title: string;
  palette?: PartPaletteScheme;
  iconFamily?: IconFamily;
}

/**
 * Compact crisp SVG score snippet rendered directly inside Home cards for the selected voice part.
 */
export function SheetMusicThumbnail(props: SheetMusicThumbnailProps) {
  const { score, part, title } = props;
  const scheme = props.palette ?? getActivePalette();

  const engraved = useMemo(() => {
    if (!score) return null;
    return engraveSheetMusic(score, {
      mode: "thumbnail",
      myPart: part,
      layout: "part",
      systemWidth: 320,
    });
  }, [score, part]);

  if (!engraved) {
    return (
      <div class="sheet-thumb-frame sheet-thumb-loading" role="status">
        <div class="sheet-thumb-staff-lines">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        <span class="sheet-thumb-caption">Loading score…</span>
      </div>
    );
  }

  return (
    <div class="sheet-thumb-frame" data-testid={`sheet-thumb-${score?.slug ?? "song"}-${part}`}>
      <svg
        class="sheet-thumb-svg"
        viewBox={`0 0 ${engraved.width} ${engraved.height}`}
        role="img"
        aria-label={`${title} — ${part} sheet music preview`}
        preserveAspectRatio="xMidYMid meet"
      >
        {engraved.systems.map((sys) =>
          renderSystemSvgContent(
            sys,
            engraved.keySig,
            engraved.beatsPerMeasure,
            engraved.beatUnit,
            engraved.stepGap,
            engraved.layout,
            part,
            scheme,
            true,
            null,
            null,
          ),
        )}
      </svg>
    </div>
  );
}

/** Tiny observable beat: lets the playhead follow playback without re-rendering the whole Stage. */
export interface BeatSignal {
  beat: number;
  set(beat: number): void;
  subscribe(fn: (beat: number) => void): () => void;
}

export function createBeatSignal(initial = 0): BeatSignal {
  const subs = new Set<(beat: number) => void>();
  return {
    beat: initial,
    set(beat) {
      if (Object.is(beat, this.beat)) return;
      this.beat = beat;
      for (const fn of subs) fn(beat);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

export interface SheetMusicStageProps {
  score: SongScore | null;
  myPart: PartName;
  activeVerseNumber: number;
  beatSignal: BeatSignal;
  loop: LoopRange | null;
  compactSplit?: boolean;
  palette?: PartPaletteScheme;
  onSeekBeat: (beat: number) => void;
  onSelectVerse: (verseNumber: number) => void;
}

/**
 * Full synchronized vector SVG SATB grand-staff sheet music view.
 * Shows only the active verse on compact mobile split views for crisp ~1.0x 2-system legibility,
 * and all stacked verses on desktop or full Sheet Music mode.
 */
export function SheetMusicStage(props: SheetMusicStageProps) {
  const { score, myPart, activeVerseNumber, beatSignal, loop, compactSplit = false } = props;
  const scheme = props.palette ?? getActivePalette();
  const partTokens = getPartColors(myPart, scheme);
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const [rawWidth, setRawWidth] = useState(520);
  const lastScrolledSystemRef = useRef<number>(-1);

  useEffect(() => {
    lastScrolledSystemRef.current = -1;
  }, [score?.slug]);

  useEffect(() => {
    const el = scrollWrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const w = el.clientWidth;
      if (w >= 180) {
        setRawWidth(Math.round(w));
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const activeVerseOnly = compactSplit && rawWidth < 680;
  const containerWidth = activeVerseOnly
    ? Math.min(720, Math.max(448, rawWidth - 12))
    : Math.min(720, Math.max(460, rawWidth - 12));

  const verseMeta = useMemo(() => {
    if (!score?.is_strophic || score.verses.length <= 1) {
      return { isNonFinalVerse: false, amenCodaStartBeat: score?.total_beats ?? 0 };
    }
    let lastVerseNumber = 1;
    for (const v of score.verses) {
      if (v.verse_number > lastVerseNumber) lastVerseNumber = v.verse_number;
    }
    return {
      isNonFinalVerse: activeVerseNumber < lastVerseNumber,
      amenCodaStartBeat: findAmenCodaStartBeat(score),
    };
  }, [score, activeVerseNumber]);

  const engraved = useMemo(() => {
    if (!score) return null;
    const hideNonFinalAmen =
      verseMeta.isNonFinalVerse && verseMeta.amenCodaStartBeat < score.total_beats - 0.1;
    return engraveSheetMusic(score, {
      mode: "full",
      myPart,
      layout: "grand",
      activeVerseNumber,
      activeVerseOnly,
      systemWidth: containerWidth,
      maxBeats: hideNonFinalAmen ? verseMeta.amenCodaStartBeat : undefined,
      repeatEnd: verseMeta.isNonFinalVerse,
    });
  }, [score, myPart, activeVerseNumber, activeVerseOnly, containerWidth, verseMeta]);

  // Memoize the static engraved SVG tree so 30Hz playback only updates the lightweight playhead & active-note halo.
  const staticSystemsSvg = useMemo(() => {
    if (!engraved) return null;
    return engraved.systems.map((sys) =>
      renderSystemSvgContent(
        sys,
        engraved.keySig,
        engraved.beatsPerMeasure,
        engraved.beatUnit,
        engraved.stepGap,
        engraved.layout,
        myPart,
        scheme,
        false,
        null,
        loop,
      ),
    );
  }, [engraved, myPart, scheme, loop]);

  const handleSvgClick = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (!engraved) return;
    const svgEl = event.currentTarget.querySelector("svg") ?? event.currentTarget;
    const rect = svgEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const localX = ((event.clientX - rect.left) / rect.width) * engraved.width;
    const localY = ((event.clientY - rect.top) / rect.height) * engraved.height;

    let bestSys = engraved.systems[0];
    let bestDist = Number.POSITIVE_INFINITY;
    for (const sys of engraved.systems) {
      const midY = sys.y + sys.height * 0.5;
      const dist = Math.abs(localY - midY);
      if (dist < bestDist) {
        bestDist = dist;
        bestSys = sys;
      }
    }
    if (!bestSys) return;
    const word = lyricAt(bestSys, localX, localY);
    if (word) {
      if (word.verseNumber !== activeVerseNumber) props.onSelectVerse(word.verseNumber);
      props.onSeekBeat(word.startBeat);
      return;
    }
    const beat = engraved.hitTestBeat(bestSys.index, localX);
    if (beat !== null) {
      props.onSeekBeat(beat);
    }
  };

  const handleSvgKeyDown = (event: KeyboardEvent) => {
    if (!score) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      props.onSeekBeat(Math.max(0, beatSignal.beat - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      props.onSeekBeat(Math.min(score.total_beats, beatSignal.beat + 1));
    }
  };

  return (
    <section
      class="sheet-stage-panel"
      aria-label="Sheet music score"
      data-testid="sheet-music-stage"
    >
      <div ref={scrollWrapRef} class="sheet-stage-scroll">
        {!engraved ? (
          <div class="sheet-stage-empty">Loading sheet music…</div>
        ) : (
          <button
            type="button"
            class="sheet-stage-interactive"
            aria-label={`${score?.title ?? "Hymn"} score highlighting ${myPart}. Tap a measure or a word to jump there, or use arrow keys.`}
            onClick={handleSvgClick}
            onKeyDown={handleSvgKeyDown}
          >
            <svg
              class="sheet-stage-svg"
              viewBox={`0 0 ${engraved.width} ${engraved.height}`}
              aria-hidden="true"
            >
              {staticSystemsSvg}
            </svg>
            <SheetPlayheadOverlay
              engraved={engraved}
              beatSignal={beatSignal}
              main={partTokens.main}
              soft={partTokens.soft}
              scrollWrapRef={scrollWrapRef}
              lastScrolledSystemRef={lastScrolledSystemRef}
            />
          </button>
        )}
      </div>
    </section>
  );
}

interface SheetPlayheadOverlayProps {
  engraved: EngravedSheet;
  beatSignal: BeatSignal;
  main: string;
  soft: string;
  scrollWrapRef: { current: HTMLDivElement | null };
  lastScrolledSystemRef: { current: number };
}

/**
 * Playhead + active-note halo on their own SVG layer, subscribed to the beat signal so playback
 * re-renders only this small tree (not the engraved score or the Stage).
 */
function SheetPlayheadOverlay(props: SheetPlayheadOverlayProps) {
  const { engraved, beatSignal, scrollWrapRef, lastScrolledSystemRef } = props;
  const [currentBeat, setCurrentBeat] = useState(beatSignal.beat);
  useEffect(() => {
    setCurrentBeat(beatSignal.beat);
    return beatSignal.subscribe(setCurrentBeat);
  }, [beatSignal]);

  const playhead = useMemo(() => {
    if (!engraved) return null;
    return engraved.beatToPosition(currentBeat);
  }, [engraved, currentBeat]);

  const activeNoteHalo = useMemo(() => {
    if (!engraved || !playhead) return null;
    const sys = engraved.systems[playhead.systemIndex];
    if (!sys) return null;
    const rx = engraved.stepGap * 1.18;
    const ry = engraved.stepGap * 0.88;
    const activeNotes: EngravedNote[] = [];
    for (let i = 0; i < sys.notes.length; i++) {
      const n = sys.notes[i];
      if (n?.isMyPart && currentBeat >= n.startBeat - 0.02 && currentBeat < n.endBeat + 0.02) {
        activeNotes.push(n);
      }
    }
    if (activeNotes.length === 0) return null;
    return (
      <g pointer-events="none">
        {activeNotes.map((note) => (
          <g key={`halo-${note.id}`}>
            <ellipse
              cx={note.x}
              cy={note.y}
              rx={rx + 6.5}
              ry={ry + 6.5}
              fill={props.soft}
              opacity="0.65"
            />
            <ellipse cx={note.x} cy={note.y} rx={rx + 3.8} ry={ry + 3.8} fill={props.soft} />
          </g>
        ))}
      </g>
    );
  }, [engraved, playhead, currentBeat, props.soft]);

  // Scroll smoothly on natural 1-system advance; snap cleanly on multi-system jumps or verse wraps.
  // Layout effect: useEffect would ask for one more frame on every playhead step.
  useLayoutEffect(() => {
    const el = scrollWrapRef.current;
    if (!el || !playhead || !engraved) return;
    const prevSys = lastScrolledSystemRef.current;
    if (prevSys === playhead.systemIndex) return;
    lastScrolledSystemRef.current = playhead.systemIndex;

    const sys = engraved.systems[playhead.systemIndex];
    if (!sys) return;
    const svgEl = el.querySelector("svg");
    const scale = svgEl ? svgEl.clientWidth / engraved.width : 1;
    const targetTop = Math.max(0, sys.y * scale - 6);
    if (Math.abs(el.scrollTop - targetTop) > 16) {
      const reduceMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const isNaturalSingleStep = prevSys >= 0 && playhead.systemIndex === prevSys + 1;
      el.scrollTo({
        top: targetTop,
        behavior: reduceMotion || !isNaturalSingleStep ? "auto" : "smooth",
      });
    }
  }, [playhead, engraved, scrollWrapRef, lastScrolledSystemRef]);

  // Own compositor layer (see .sheet-stage-overlay): the moving playhead never repaints the score.
  return (
    <svg
      class="sheet-stage-overlay"
      viewBox={`0 0 ${engraved.width} ${engraved.height}`}
      aria-hidden="true"
    >
      {activeNoteHalo}

      {playhead && (
        <g pointer-events="none" data-testid="sheet-playhead">
          <rect
            x={playhead.x - 1.5}
            y={playhead.topY}
            width="3"
            height={Math.max(20, playhead.bottomY - playhead.topY)}
            rx="1.5"
            fill={props.main}
            opacity="0.76"
          />
        </g>
      )}
    </svg>
  );
}
