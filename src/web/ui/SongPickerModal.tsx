import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { PartName, ServiceSet, SongScore, SongSummary } from "../../shared/baml.js";
import { bestKey, type ClientSession, type ClientSessionSnapshot } from "../state/session.js";
import { getPartColors } from "../theme/palettes.js";
import type { DesignStyleSpec } from "../theme/styles.js";
import { MedalBadge } from "./MedalBadge.js";
import { SheetMusicThumbnail } from "./SheetMusicView.js";
import { IconSearch } from "./VoiceIcons.js";

export interface SongPickerModalProps {
  open: boolean;
  currentSlug: string;
  myPart: PartName;
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  designStyle: DesignStyleSpec;
  serviceSet: ServiceSet | null;
  allSongs: SongSummary[];
  onSelectSong: (slug: string) => void;
  onClose: () => void;
}

interface PickerTileEntry {
  slug: string;
  title: string;
  subtitle: string;
  roleLabel: string | null;
  defaultBpm: number | null;
  verseCount: number | null;
}

export function SongPickerModal(props: SongPickerModalProps) {
  const { open, currentSlug, myPart, session, snapshot, designStyle, serviceSet, allSongs } = props;
  const [query, setQuery] = useState("");
  const [loadedScores, setLoadedScores] = useState<Record<string, SongScore>>({});
  const fetchedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, props.onClose]);

  const sundayEntries = useMemo<PickerTileEntry[]>(() => {
    if (!serviceSet) return [];
    return [...serviceSet.songs]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((entry) => {
        const s = entry.song;
        const role = entry.liturgical_role?.trim();
        return {
          slug: entry.song_slug,
          title: s?.title ?? entry.song_slug,
          subtitle: [s?.tune_name, s?.composer].filter(Boolean).join(" · "),
          roleLabel: role && role.toLowerCase() !== "hymn" ? role : null,
          defaultBpm: s?.default_bpm ?? null,
          verseCount: s?.verse_count ?? null,
        };
      });
  }, [serviceSet]);

  const sundaySlugs = useMemo(() => new Set(sundayEntries.map((e) => e.slug)), [sundayEntries]);

  const libraryEntries = useMemo<PickerTileEntry[]>(() => {
    return allSongs
      .filter((s) => !sundaySlugs.has(s.slug))
      .map((s) => ({
        slug: s.slug,
        title: s.title,
        subtitle: [s.tune_name, s.composer].filter(Boolean).join(" · "),
        roleLabel: null,
        defaultBpm: s.default_bpm,
        verseCount: s.verse_count,
      }));
  }, [allSongs, sundaySlugs]);

  const tokens = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);

  const matchesTokens = (item: PickerTileEntry) => {
    if (tokens.length === 0) return true;
    const hay = `${item.title} ${item.subtitle} ${item.roleLabel ?? ""} ${item.slug}`.toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  };

  const filteredSunday = useMemo(
    () => sundayEntries.filter(matchesTokens),
    [sundayEntries, tokens],
  );
  const filteredLibrary = useMemo(
    () => libraryEntries.filter(matchesTokens),
    [libraryEntries, tokens],
  );

  // Hydrate preview scores when modal opens so every tile shows crisp SVG notation
  useEffect(() => {
    if (!open) return;
    const slugs = new Set<string>();
    for (const item of filteredSunday) slugs.add(item.slug);
    for (const item of filteredLibrary.slice(0, 12)) slugs.add(item.slug);
    if (slugs.size === 0) return;

    let cancelled = false;
    const immediate: Record<string, SongScore> = {};
    const toFetch: string[] = [];

    for (const slug of slugs) {
      if (fetchedRef.current.has(slug)) continue;
      const cached = session.getCachedSong(slug);
      if (cached) {
        fetchedRef.current.add(slug);
        immediate[slug] = cached.score;
      } else {
        fetchedRef.current.add(slug);
        toFetch.push(slug);
      }
    }

    if (Object.keys(immediate).length > 0) {
      setLoadedScores((prev) => ({ ...immediate, ...prev }));
    }
    if (toFetch.length === 0) return;

    Promise.all(
      toFetch.map(async (slug) => {
        try {
          const detail = await session.loadSong(slug);
          return [slug, detail.score] as const;
        } catch {
          fetchedRef.current.delete(slug);
          return null;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const updates: Record<string, SongScore> = {};
      for (const pair of pairs) {
        if (pair) updates[pair[0]] = pair[1];
      }
      if (Object.keys(updates).length > 0) {
        setLoadedScores((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [open, filteredSunday, filteredLibrary, session]);

  if (!open) return null;

  const partTokens = getPartColors(myPart, designStyle.palette);

  const renderTile = (item: PickerTileEntry) => {
    const isCurrent = item.slug === currentSlug;
    const key = bestKey(item.slug, myPart);
    const best = snapshot.personalBests[key];
    const mastery = snapshot.mastery[key];
    const previewScore = loadedScores[item.slug] ?? session.getCachedSong(item.slug)?.score ?? null;

    return (
      <button
        key={item.slug}
        type="button"
        class={`song-picker-tile ${isCurrent ? "song-picker-tile-active" : ""}`}
        style={
          isCurrent
            ? {
                borderColor: partTokens.main,
                boxShadow: `0 0 0 2px ${partTokens.soft}, var(--card-shadow)`,
              }
            : undefined
        }
        aria-current={isCurrent ? "true" : undefined}
        data-testid={`song-picker-tile-${item.slug}`}
        onClick={() => {
          props.onSelectSong(item.slug);
          props.onClose();
        }}
      >
        <div class="song-picker-tile-head">
          <div class="song-picker-tile-meta">
            <div class="song-picker-tile-badges">
              {item.roleLabel && <span class="song-role-badge">{item.roleLabel}</span>}
              {isCurrent && (
                <span
                  class="song-current-badge"
                  style={{ background: partTokens.soft, color: partTokens.main }}
                >
                  Current
                </span>
              )}
            </div>
            <span class="song-picker-tile-title">{item.title}</span>
            {item.subtitle && <span class="song-picker-tile-sub">{item.subtitle}</span>}
          </div>
          <div class="song-picker-tile-right">
            {mastery && mastery.tier >= 1 ? (
              <MedalBadge
                size="card"
                tier={mastery.tier}
                accuracyPct={best ?? mastery.bestPct}
                accentColor={partTokens.main}
              />
            ) : (
              best !== undefined && <span class="best-badge">{Math.round(best)}%</span>
            )}
            {item.defaultBpm !== null && (
              <span class="song-picker-bpm-chip">{Math.round(item.defaultBpm)} BPM</span>
            )}
          </div>
        </div>

        <SheetMusicThumbnail
          score={previewScore}
          part={myPart}
          title={item.title}
          palette={designStyle.palette}
          iconFamily={designStyle.iconFamily}
        />
      </button>
    );
  };

  return (
    <div class="modal-backdrop modal-backdrop-center">
      <button
        type="button"
        class="modal-backdrop-dismiss"
        aria-label="Close song picker"
        onClick={props.onClose}
      />
      <section
        class="song-picker-panel"
        role="dialog"
        aria-label="Choose a song"
        data-testid="song-picker-modal"
      >
        <div class="song-picker-header">
          <div>
            <h2 class="sheet-title">Choose a Song</h2>
            {serviceSet && (
              <p class="hint-text" style={{ margin: "2px 0 0" }}>
                {serviceSet.label} · {serviceSet.service_date}
              </p>
            )}
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-icon-round"
            aria-label="Close song picker"
            onClick={props.onClose}
          >
            ✕
          </button>
        </div>

        <div class="search-field">
          <IconSearch class="search-field-icon" size={16} />
          <input
            type="search"
            class="search-input search-input-with-icon"
            placeholder="Filter songs, tunes, composers…"
            aria-label="Filter songs"
            data-testid="song-picker-search"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
        </div>

        <div class="song-picker-scroll">
          {filteredSunday.length > 0 && (
            <div class="song-picker-group">
              <span class="setting-label">
                This Sunday{serviceSet ? ` · ${serviceSet.label}` : ""}
              </span>
              <div class="song-picker-grid">{filteredSunday.map(renderTile)}</div>
            </div>
          )}

          {filteredLibrary.length > 0 && (
            <div class="song-picker-group">
              <span class="setting-label">Library</span>
              <div class="song-picker-grid">{filteredLibrary.map(renderTile)}</div>
            </div>
          )}

          {filteredSunday.length === 0 && filteredLibrary.length === 0 && (
            <div class="empty-card">No songs match "{query.trim()}".</div>
          )}
        </div>
      </section>
    </div>
  );
}
