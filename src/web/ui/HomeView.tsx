import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  type HomePulse,
  PART_NAMES,
  type PartName,
  type ServiceSet,
  type SongScore,
  type SongSummary,
} from "../../shared/baml.js";
import { bestKey, type ClientSession, type ClientSessionSnapshot } from "../state/session.js";
import { getPartColors } from "../theme/palettes.js";
import { type DesignStyleSpec, toggleDesignTone } from "../theme/styles.js";
import { AcousticAura, createInitialAuraReactiveState } from "./AcousticAura.js";
import { LiquidPartPicker } from "./LiquidPartPicker.js";
import { SheetMusicThumbnail } from "./SheetMusicView.js";
import { IconMoon, IconSparkles, IconSun } from "./VoiceIcons.js";

export interface HomeViewProps {
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  designStyle: DesignStyleSpec;
  serviceSet: ServiceSet | null;
  pulse: HomePulse;
  initialArchiveSongs: SongSummary[];
  loading: boolean;
  error: string | null;
  onSelectSong: (slug: string, part?: PartName) => void;
  onOpenAuth: () => void;
  onOpenDesignContest: () => void;
}

export function HomeView(props: HomeViewProps) {
  const { session, snapshot, designStyle, serviceSet, pulse, initialArchiveSongs } = props;
  const palette = designStyle.palette;
  const homeAuraRef = useRef(createInitialAuraReactiveState());
  const [query, setQuery] = useState("");
  const [serverMatch, setServerMatch] = useState<{ query: string; songs: SongSummary[] } | null>(
    null,
  );
  const [searching, setSearching] = useState(false);
  const [loadedScores, setLoadedScores] = useState<Record<string, SongScore>>({});
  const fetchedSlugsRef = useRef<Set<string>>(new Set());
  const searchRequestSeq = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    const seq = ++searchRequestSeq.current;
    if (!trimmed) {
      setServerMatch(null);
      setSearching(false);
      return;
    }

    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await session.searchArchive(trimmed);
        if (searchRequestSeq.current === seq) {
          setServerMatch({ query: trimmed, songs: res.songs });
        }
      } catch {
        // Keep tokenized local filter fallback when offline.
      } finally {
        if (searchRequestSeq.current === seq) {
          setSearching(false);
        }
      }
    }, 160);

    return () => clearTimeout(timer);
  }, [query, session]);

  const orderedSundaySongs = useMemo(() => {
    if (!serviceSet) return [];
    return [...serviceSet.songs].sort((a, b) => a.sort_order - b.sort_order);
  }, [serviceSet]);

  const sundaySlugSet = useMemo(
    () => new Set(orderedSundaySongs.map((entry) => entry.song_slug)),
    [orderedSundaySongs],
  );

  const isSearching = query.trim().length > 0;

  const filteredArchive = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return initialArchiveSongs.filter((song) => !sundaySlugSet.has(song.slug));
    }
    if (serverMatch && serverMatch.query === trimmed) {
      return serverMatch.songs;
    }
    const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    return initialArchiveSongs.filter((song) => {
      const hay =
        `${song.title} ${song.tune_name ?? ""} ${song.composer ?? ""} ${song.slug}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [serverMatch, initialArchiveSongs, query, sundaySlugSet]);

  // Eagerly hydrate visible SongScores once per slug so cards display real SVG notation immediately.
  useEffect(() => {
    const slugs = new Set<string>();
    for (const entry of orderedSundaySongs) slugs.add(entry.song_slug);
    for (const song of filteredArchive.slice(0, 12)) slugs.add(song.slug);
    if (slugs.size === 0) return;

    let cancelled = false;
    const immediate: Record<string, SongScore> = {};
    const toFetch: string[] = [];

    for (const slug of slugs) {
      if (fetchedSlugsRef.current.has(slug)) continue;
      const cached = session.getCachedSong(slug);
      if (cached) {
        fetchedSlugsRef.current.add(slug);
        immediate[slug] = cached.score;
      } else {
        fetchedSlugsRef.current.add(slug);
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
          fetchedSlugsRef.current.delete(slug);
          return null;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      const updates: Record<string, SongScore> = {};
      for (const item of pairs) {
        if (item) {
          updates[item[0]] = item[1];
        }
      }
      if (Object.keys(updates).length > 0) {
        setLoadedScores((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [orderedSundaySongs, filteredArchive, session]);

  const accountLabel = snapshot.authenticated
    ? snapshot.user?.display_name || snapshot.user?.email || "Account"
    : "Sign In";

  const selectedPart = snapshot.preferredPart;
  const totalPulse = Math.max(0, pulse.total_parts_rehearsed);

  const pulseByPart = useMemo(() => {
    const map = new Map<PartName, number>();
    for (const item of pulse.by_part) {
      map.set(item.part, Math.max(0, item.count));
    }
    return PART_NAMES.map((part) => ({
      part,
      count: map.get(part) ?? 0,
      tokens: getPartColors(part, palette),
    }));
  }, [pulse.by_part, palette]);

  return (
    <main
      class="home-shell"
      onPointerDown={(e) => {
        const w = typeof window !== "undefined" ? window.innerWidth || 390 : 390;
        const h = typeof window !== "undefined" ? window.innerHeight || 844 : 844;
        homeAuraRef.current.touchX = Math.max(0, Math.min(1, e.clientX / w));
        homeAuraRef.current.touchY = Math.max(0, Math.min(1, 1 - e.clientY / h));
        homeAuraRef.current.touchPulse = 0.72;
      }}
    >
      <AcousticAura style={designStyle} activePart={selectedPart} reactiveRef={homeAuraRef} />

      <header class="home-header">
        <div class="brand-lockup">
          <img
            src="/brand/saint-pauls-cross.png"
            alt="Choirdio"
            class="brand-logo"
            data-testid="brand-logo"
          />
          <h1 class="brand-title">Choirdio</h1>
        </div>

        <div class="home-header-actions">
          <button
            type="button"
            class="btn btn-liquid btn-icon-round theme-tone-btn"
            aria-label={
              designStyle.tone === "dark"
                ? "Switch to Stained-Glass Light theme"
                : "Switch to Stained-Glass Dark theme"
            }
            title={
              designStyle.tone === "dark"
                ? "Switch to Stained-Glass Light"
                : "Switch to Stained-Glass Dark"
            }
            data-testid="theme-tone-toggle"
            onClick={() => toggleDesignTone()}
          >
            {designStyle.tone === "dark" ? <IconSun size={18} /> : <IconMoon size={18} />}
          </button>

          <button
            type="button"
            class="btn btn-liquid style-studio-pill"
            aria-label="Open Vibe Studio"
            data-testid="design-contest-link"
            onClick={props.onOpenDesignContest}
          >
            <IconSparkles />
            <span>Vibe</span>
          </button>

          <button
            type="button"
            class="btn btn-liquid account-pill"
            data-testid="auth-trigger"
            onClick={props.onOpenAuth}
          >
            {accountLabel}
          </button>
        </div>
      </header>

      <section class="part-picker-bar" aria-label="Voice part">
        <LiquidPartPicker
          selectedPart={selectedPart}
          style={designStyle}
          onSelect={(part) => void session.setPreferredPart(part)}
          testIdPrefix="home-preferred-part"
          ariaLabel="Voice part"
        />
      </section>

      {props.error && (
        <div class="empty-card" role="status">
          {props.error}
        </div>
      )}

      <section aria-labelledby="this-sunday-heading">
        <div class="sunday-header-row">
          <div class="sunday-heading-group">
            <h2 id="this-sunday-heading" class="section-heading">
              This Sunday{serviceSet ? ` · ${serviceSet.label}` : ""}
            </h2>
            {serviceSet && <span class="section-meta">{serviceSet.service_date}</span>}
          </div>

          <div
            role="status"
            class="pulse-inline"
            aria-label={pulse.display_text}
            title={pulse.display_text}
            data-testid="community-pulse"
          >
            <div class="pulse-bar-track" aria-hidden="true">
              {totalPulse === 0 ? (
                <span class="pulse-bar-empty" />
              ) : (
                pulseByPart.map(({ part, count, tokens }) =>
                  count > 0 ? (
                    <span
                      key={part}
                      class="pulse-bar-seg"
                      style={{
                        width: `${(count / totalPulse) * 100}%`,
                        background: tokens.main,
                      }}
                    />
                  ) : null,
                )
              )}
            </div>
            <div class="pulse-dots-row">
              {pulseByPart.map(({ part, count, tokens }) => (
                <span key={part} class="pulse-dot-item" title={`${part}: ${count}`}>
                  <span class="pulse-dot" style={{ background: tokens.main }} aria-hidden="true" />
                  <span>{count}</span>
                </span>
              ))}
            </div>
          </div>
        </div>

        {props.loading && orderedSundaySongs.length === 0 ? (
          <div class="empty-card">Loading…</div>
        ) : orderedSundaySongs.length === 0 ? (
          <div class="empty-card">No active service set yet.</div>
        ) : (
          <div class="song-list" data-testid="sunday-song-list">
            {orderedSundaySongs.map((entry) => {
              const summary = entry.song;
              const title = summary?.title ?? entry.song_slug;
              const subtitle = [summary?.tune_name, summary?.composer].filter(Boolean).join(" · ");
              const best = snapshot.personalBests[bestKey(entry.song_slug, selectedPart)];
              const previewScore = loadedScores[entry.song_slug] ?? null;
              const roleLabel = entry.liturgical_role?.trim();
              const showRole = Boolean(roleLabel && roleLabel.toLowerCase() !== "hymn");

              return (
                <article
                  key={`${entry.sort_order}-${entry.song_slug}`}
                  class="song-card song-card-sunday"
                  style={{
                    borderLeftColor: getPartColors(selectedPart, palette).main,
                    "--card-glow": getPartColors(selectedPart, palette).glow,
                  }}
                  data-testid={`sunday-song-${entry.song_slug}`}
                >
                  <div class="song-card-top">
                    <button
                      type="button"
                      class="song-card-main"
                      onClick={() => props.onSelectSong(entry.song_slug, selectedPart)}
                    >
                      {showRole && <span class="song-role-badge">{roleLabel}</span>}
                      <span class="song-title">{title}</span>
                      {subtitle && <span class="song-subtitle">{subtitle}</span>}
                    </button>
                    {best !== undefined && (
                      <span class="best-badge" title="Personal best">
                        {Math.round(best)}%
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    class="sheet-thumb-trigger"
                    aria-label={`Practice ${title} as ${selectedPart}`}
                    onClick={() => props.onSelectSong(entry.song_slug, selectedPart)}
                  >
                    <SheetMusicThumbnail
                      score={previewScore}
                      part={selectedPart}
                      title={title}
                      palette={palette}
                      iconFamily={designStyle.iconFamily}
                    />
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="archive-heading">
        <div class="section-heading-row" style={{ marginBottom: "10px" }}>
          <h2 id="archive-heading" class="section-heading">
            Library
          </h2>
          {(isSearching || filteredArchive.length > 0) && (
            <span class="section-meta">{searching ? "…" : filteredArchive.length}</span>
          )}
        </div>

        <div class="search-box-wrap" style={{ marginBottom: "12px" }}>
          <input
            type="search"
            class="search-input"
            placeholder="Search library…"
            aria-label="Search library"
            data-testid="archive-search-input"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
        </div>

        {isSearching && filteredArchive.length === 0 ? (
          <div class="empty-card">No matches for "{query.trim()}".</div>
        ) : filteredArchive.length > 0 ? (
          <div class="song-list" data-testid="archive-song-list">
            {filteredArchive.map((song) => {
              const subtitle = [song.tune_name, song.composer].filter(Boolean).join(" · ");
              const best = snapshot.personalBests[bestKey(song.slug, selectedPart)];
              const previewScore = loadedScores[song.slug] ?? null;

              return (
                <article
                  key={song.slug}
                  class="song-card"
                  data-testid={`archive-song-${song.slug}`}
                >
                  <div class="song-card-top">
                    <button
                      type="button"
                      class="song-card-main"
                      onClick={() => props.onSelectSong(song.slug, selectedPart)}
                    >
                      <span class="song-title">{song.title}</span>
                      {subtitle && <span class="song-subtitle">{subtitle}</span>}
                    </button>
                    {best !== undefined && <span class="best-badge">{Math.round(best)}%</span>}
                  </div>

                  <button
                    type="button"
                    class="sheet-thumb-trigger"
                    aria-label={`Practice ${song.title} as ${selectedPart}`}
                    onClick={() => props.onSelectSong(song.slug, selectedPart)}
                  >
                    <SheetMusicThumbnail
                      score={previewScore}
                      part={selectedPart}
                      title={song.title}
                      palette={palette}
                      iconFamily={designStyle.iconFamily}
                    />
                  </button>
                </article>
              );
            })}
          </div>
        ) : null}
      </section>
    </main>
  );
}
