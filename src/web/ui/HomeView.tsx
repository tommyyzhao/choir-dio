import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  type HomePulse,
  PART_NAMES,
  type PartName,
  type ServiceSet,
  type SongScore,
  type SongSummary,
} from "../../shared/baml.js";
import type { MasteryRecord } from "../state/insights.js";
import { bestKey, type ClientSession, type ClientSessionSnapshot } from "../state/session.js";
import { getPartColors } from "../theme/palettes.js";
import { type DesignStyleSpec, toggleDesignTone } from "../theme/styles.js";
import { LiquidPartPicker } from "./LiquidPartPicker.js";
import { MedalBadge } from "./MedalBadge.js";
import { RoseWindow } from "./RoseWindow.js";
import { SheetMusicThumbnail } from "./SheetMusicView.js";
import {
  GITHUB_REPO_URL,
  IconGitHub,
  IconMoon,
  IconSearch,
  IconSun,
  VoiceIcon,
} from "./VoiceIcons.js";

export interface HomeViewProps {
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  designStyle: DesignStyleSpec;
  serviceSet: ServiceSet | null;
  pulse: HomePulse;
  mastery?: Record<string, MasteryRecord>;
  lastRehearsedPart?: PartName | null;
  initialArchiveSongs: SongSummary[];
  loading: boolean;
  error: string | null;
  onSelectSong: (slug: string, part?: PartName) => void;
}

export function HomeView(props: HomeViewProps) {
  const { session, snapshot, designStyle, serviceSet, pulse, initialArchiveSongs } = props;
  const palette = designStyle.palette;
  const [query, setQuery] = useState("");
  const [serverMatch, setServerMatch] = useState<{ query: string; songs: SongSummary[] } | null>(
    null,
  );
  const [searching, setSearching] = useState(false);
  const [loadedScores, setLoadedScores] = useState<Record<string, SongScore>>({});
  const fetchedSlugsRef = useRef<Set<string>>(new Set());
  const searchRequestSeq = useRef(0);
  const [pulseOpen, setPulseOpen] = useState(false);
  const [pulsePinned, setPulsePinned] = useState(false);
  const pulseHeaderRef = useRef<HTMLDivElement | null>(null);
  const pulseOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pulseCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPulseTimers = useCallback(() => {
    if (pulseOpenTimerRef.current) {
      clearTimeout(pulseOpenTimerRef.current);
      pulseOpenTimerRef.current = null;
    }
    if (pulseCloseTimerRef.current) {
      clearTimeout(pulseCloseTimerRef.current);
      pulseCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearPulseTimers, [clearPulseTimers]);

  useEffect(() => {
    if (!pulseOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const container = pulseHeaderRef.current;
      if (container && event.target instanceof Node && !container.contains(event.target)) {
        clearPulseTimers();
        setPulseOpen(false);
        setPulsePinned(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearPulseTimers();
        setPulseOpen(false);
        setPulsePinned(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [clearPulseTimers, pulseOpen]);

  const canHoverPulse = () =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  const handlePulseMouseEnter = () => {
    if (!canHoverPulse()) return;
    clearPulseTimers();
    if (!pulseOpen) {
      pulseOpenTimerRef.current = setTimeout(() => {
        setPulseOpen(true);
      }, 120);
    }
  };

  const handlePulseMouseLeave = () => {
    if (!canHoverPulse()) return;
    clearPulseTimers();
    if (!pulsePinned) {
      pulseCloseTimerRef.current = setTimeout(() => {
        setPulseOpen(false);
      }, 240);
    }
  };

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
        `${song.title} ${song.tune_name ?? ""} ${song.composer ?? ""} ${song.slug} ${song.services ?? ""}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [serverMatch, initialArchiveSongs, query, sundaySlugSet]);

  // Hydrate Sunday songs immediately (above the fold), then stagger Library scores in small chunks so mobile scrolling stays silky.
  useEffect(() => {
    const prioritySlugs: string[] = [];
    const deferredSlugs: string[] = [];
    const seen = new Set<string>();

    for (const entry of orderedSundaySongs) {
      if (!seen.has(entry.song_slug)) {
        seen.add(entry.song_slug);
        prioritySlugs.push(entry.song_slug);
      }
    }
    for (const song of filteredArchive.slice(0, 12)) {
      if (!seen.has(song.slug)) {
        seen.add(song.slug);
        deferredSlugs.push(song.slug);
      }
    }
    if (prioritySlugs.length === 0 && deferredSlugs.length === 0) return;

    let cancelled = false;
    const immediate: Record<string, SongScore> = {};
    const collectToFetch = (list: string[]): string[] => {
      const out: string[] = [];
      for (const slug of list) {
        if (fetchedSlugsRef.current.has(slug)) continue;
        const cached = session.getCachedSong(slug);
        if (cached) {
          fetchedSlugsRef.current.add(slug);
          immediate[slug] = cached.score;
        } else {
          fetchedSlugsRef.current.add(slug);
          out.push(slug);
        }
      }
      return out;
    };

    const priorityFetch = collectToFetch(prioritySlugs);
    const deferredFetch = collectToFetch(deferredSlugs);

    if (Object.keys(immediate).length > 0) {
      setLoadedScores((prev) => ({ ...immediate, ...prev }));
    }

    const fetchBatch = async (slugs: string[]) => {
      if (slugs.length === 0 || cancelled) return;
      const pairs = await Promise.all(
        slugs.map(async (slug) => {
          try {
            const detail = await session.loadSong(slug);
            return [slug, detail.score] as const;
          } catch {
            fetchedSlugsRef.current.delete(slug);
            return null;
          }
        }),
      );
      if (cancelled) return;
      const updates: Record<string, SongScore> = {};
      for (const item of pairs) {
        if (item) updates[item[0]] = item[1];
      }
      if (Object.keys(updates).length > 0) {
        setLoadedScores((prev) => ({ ...prev, ...updates }));
      }
    };

    let deferredTimer: ReturnType<typeof setTimeout> | null = null;
    void fetchBatch(priorityFetch).then(() => {
      if (cancelled || deferredFetch.length === 0) return;
      const runChunks = async () => {
        for (let i = 0; i < deferredFetch.length; i += 4) {
          if (cancelled) return;
          await fetchBatch(deferredFetch.slice(i, i + 4));
          if (i + 4 < deferredFetch.length) {
            await new Promise<void>((resolve) => {
              deferredTimer = setTimeout(resolve, 60);
            });
          }
        }
      };
      deferredTimer = setTimeout(() => {
        void runChunks();
      }, 120);
    });

    return () => {
      cancelled = true;
      if (deferredTimer) clearTimeout(deferredTimer);
    };
  }, [orderedSundaySongs, filteredArchive, session]);

  const selectedPart = snapshot.preferredPart;
  const selectedPartTokens = getPartColors(selectedPart, palette);
  const masteryMap = props.mastery ?? snapshot.mastery;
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
    <main class="home-shell">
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
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            class="btn btn-liquid btn-icon-round github-repo-btn"
            aria-label="View source on GitHub"
            title="View source on GitHub"
            data-testid="github-repo-link"
          >
            <IconGitHub size={18} />
          </a>

          <button
            type="button"
            class="btn btn-liquid btn-icon-round theme-tone-btn"
            aria-label={
              designStyle.tone === "dark"
                ? "Switch to Sunlit Stained Glass light theme"
                : "Switch to Stained-Glass Caustics dark theme"
            }
            title={designStyle.tone === "dark" ? "Light theme" : "Dark theme"}
            data-testid="theme-tone-toggle"
            onClick={() => toggleDesignTone()}
          >
            {designStyle.tone === "dark" ? <IconSun size={18} /> : <IconMoon size={18} />}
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
        <div ref={pulseHeaderRef} class="sunday-header-row">
          <div class="sunday-heading-group">
            <h2 id="this-sunday-heading" class="section-heading">
              This Sunday{serviceSet ? ` · ${serviceSet.label}` : ""}
            </h2>
            {serviceSet && <span class="section-meta">{serviceSet.service_date}</span>}
          </div>

          <button
            type="button"
            class={`pulse-inline ${pulseOpen ? "pulse-inline-open" : ""}`}
            aria-expanded={pulseOpen}
            aria-controls="community-pulse-popover"
            aria-label={pulse.display_text}
            data-testid="community-pulse"
            onMouseEnter={handlePulseMouseEnter}
            onMouseLeave={handlePulseMouseLeave}
            onClick={() => {
              clearPulseTimers();
              setPulseOpen((prev) => {
                const next = !prev;
                setPulsePinned(next);
                return next;
              });
            }}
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
                <span key={part} class="pulse-dot-item">
                  <span class="pulse-dot" style={{ background: tokens.main }} aria-hidden="true" />
                  <span>{count}</span>
                </span>
              ))}
            </div>
            <svg
              class="pulse-chevron"
              width="12"
              height="12"
              viewBox="0 0 12 12"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M3 4.5L6 7.5L9 4.5"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>

          {pulseOpen && (
            <section
              id="community-pulse-popover"
              class="pulse-popover"
              aria-label="Weekly section rehearsal breakdown"
              data-testid="community-pulse-popover"
              onMouseEnter={handlePulseMouseEnter}
              onMouseLeave={handlePulseMouseLeave}
            >
              <RoseWindow
                pulse={pulse}
                palette={palette}
                highlightPart={props.lastRehearsedPart ?? null}
                size={136}
                showLegend={false}
              />

              <div class="pulse-popover-sections">
                {pulseByPart.map(({ part, count, tokens }) => {
                  const isMine = part === selectedPart;
                  return (
                    <div
                      key={part}
                      class={`pulse-popover-chip ${isMine ? "pulse-popover-row-mine" : ""}`}
                      style={isMine ? { background: tokens.soft } : undefined}
                    >
                      <span class="pulse-popover-icon" style={{ color: tokens.main }}>
                        <VoiceIcon family={designStyle.iconFamily} part={part} size={18} />
                      </span>
                      <span class="pulse-popover-part">{part}</span>
                      <span class="pulse-popover-count">{count}</span>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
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
              const partKey = bestKey(entry.song_slug, selectedPart);
              const best = snapshot.personalBests[partKey];
              const medalTier = masteryMap[partKey]?.tier ?? 0;
              const previewScore = loadedScores[entry.song_slug] ?? null;
              const roleLabel = entry.liturgical_role?.trim();
              const showRole = Boolean(roleLabel && roleLabel.toLowerCase() !== "hymn");

              return (
                <article
                  key={`${entry.sort_order}-${entry.song_slug}`}
                  class="song-card song-card-sunday"
                  style={{
                    "--card-glow": selectedPartTokens.glow,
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
                    {(medalTier >= 1 || best !== undefined) && (
                      <div class="song-card-badges">
                        {medalTier >= 1 && (
                          <MedalBadge
                            size="card"
                            tier={medalTier}
                            accentColor={selectedPartTokens.main}
                          />
                        )}
                        {best !== undefined && (
                          <span class="best-badge" title="Personal best">
                            {Math.round(best)}%
                          </span>
                        )}
                      </div>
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

        <div class="search-field" style={{ marginBottom: "12px" }}>
          <IconSearch class="search-field-icon" size={16} />
          <input
            type="search"
            class="search-input search-input-with-icon"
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
              const partKey = bestKey(song.slug, selectedPart);
              const best = snapshot.personalBests[partKey];
              const medalTier = masteryMap[partKey]?.tier ?? 0;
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
                      {song.services && (
                        <span
                          class="song-subtitle"
                          data-testid={`archive-song-services-${song.slug}`}
                        >
                          {song.services}
                        </span>
                      )}
                    </button>
                    {(medalTier >= 1 || best !== undefined) && (
                      <div class="song-card-badges">
                        {medalTier >= 1 && (
                          <MedalBadge
                            size="card"
                            tier={medalTier}
                            accentColor={selectedPartTokens.main}
                          />
                        )}
                        {best !== undefined && (
                          <span class="best-badge" title="Personal best">
                            {Math.round(best)}%
                          </span>
                        )}
                      </div>
                    )}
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
