import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  type HomePulse,
  PART_NAMES,
  type PartName,
  partShortLabel,
  type ServiceSet,
  type SongSummary,
} from "../../shared/baml.js";
import { bestKey, type ClientSession, type ClientSessionSnapshot } from "../state/session.js";

export interface HomeViewProps {
  session: ClientSession;
  snapshot: ClientSessionSnapshot;
  serviceSet: ServiceSet | null;
  pulse: HomePulse;
  initialArchiveSongs: SongSummary[];
  loading: boolean;
  error: string | null;
  onSelectSong: (slug: string, part?: PartName) => void;
  onOpenAuth: () => void;
}

export function HomeView(props: HomeViewProps) {
  const { session, snapshot, serviceSet, pulse, initialArchiveSongs } = props;
  const [query, setQuery] = useState("");
  const [serverMatch, setServerMatch] = useState<{ query: string; songs: SongSummary[] } | null>(
    null,
  );
  const [searching, setSearching] = useState(false);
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

  const filteredArchive = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return initialArchiveSongs;
    if (serverMatch && serverMatch.query === trimmed) {
      return serverMatch.songs;
    }
    const tokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    return initialArchiveSongs.filter((song) => {
      const hay =
        `${song.title} ${song.tune_name ?? ""} ${song.composer ?? ""} ${song.slug}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [serverMatch, initialArchiveSongs, query]);

  const accountLabel = snapshot.authenticated
    ? snapshot.user?.display_name || snapshot.user?.email || "Account"
    : "Sign In";

  return (
    <main class="home-shell">
      <header class="home-header">
        <div class="brand-lockup">
          <h1 class="brand-title">choir-dio</h1>
          <span class="brand-subtitle">Calm Rehearsal Room · SATB</span>
        </div>

        <button
          type="button"
          class="btn account-pill"
          data-testid="auth-trigger"
          onClick={props.onOpenAuth}
        >
          {accountLabel}
        </button>
      </header>

      <section class="pulse-strip" aria-label="Community Pulse" data-testid="community-pulse">
        <span class="pulse-eyebrow">Community Pulse</span>
        <span class="pulse-text">{pulse.display_text}</span>
      </section>

      {props.error && (
        <div class="empty-card" role="status">
          {props.error}
        </div>
      )}

      <section aria-labelledby="this-sunday-heading">
        <div class="section-heading-row" style={{ marginBottom: "10px" }}>
          <h2 id="this-sunday-heading" class="section-heading">
            This Sunday{serviceSet ? ` · ${serviceSet.label}` : ""}
          </h2>
          {serviceSet && <span class="section-meta">{serviceSet.service_date}</span>}
        </div>

        {props.loading && orderedSundaySongs.length === 0 ? (
          <div class="empty-card">Loading Sunday service music…</div>
        ) : orderedSundaySongs.length === 0 ? (
          <div class="empty-card">
            No active Sunday service set published yet. Browse the archive below.
          </div>
        ) : (
          <div class="song-list" data-testid="sunday-song-list">
            {orderedSundaySongs.map((entry) => {
              const summary = entry.song;
              const title = summary?.title ?? entry.song_slug;
              const subtitle = [summary?.tune_name, summary?.composer].filter(Boolean).join(" · ");
              const best = snapshot.personalBests[bestKey(entry.song_slug, snapshot.preferredPart)];

              return (
                <article
                  key={`${entry.sort_order}-${entry.song_slug}`}
                  class="song-card song-card-sunday"
                  data-testid={`sunday-song-${entry.song_slug}`}
                >
                  <div class="song-card-top">
                    <button
                      type="button"
                      class="song-card-main"
                      onClick={() => props.onSelectSong(entry.song_slug)}
                    >
                      <span class="song-role-badge">{entry.liturgical_role}</span>
                      <span class="song-title">{title}</span>
                      {subtitle && <span class="song-subtitle">{subtitle}</span>}
                    </button>
                    {best !== undefined && (
                      <span class="best-badge" title="Personal best">
                        Best {Math.round(best)}%
                      </span>
                    )}
                  </div>

                  <div class="part-chips-row">
                    <span class="part-chips-label">Part:</span>
                    {PART_NAMES.map((part) => {
                      const isPref = part === snapshot.preferredPart;
                      return (
                        <button
                          key={part}
                          type="button"
                          class={`part-chip ${isPref ? "part-chip-preferred" : ""}`}
                          aria-label={`Rehearse ${title} as ${part}`}
                          onClick={() => props.onSelectSong(entry.song_slug, part)}
                        >
                          {partShortLabel(part)}
                        </button>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="archive-heading">
        <div class="section-heading-row" style={{ marginBottom: "10px" }}>
          <h2 id="archive-heading" class="section-heading">
            Permanent Archive
          </h2>
          <span class="section-meta">
            {searching
              ? "Searching…"
              : `${filteredArchive.length} hymn${filteredArchive.length === 1 ? "" : "s"}`}
          </span>
        </div>

        <div class="search-box-wrap" style={{ marginBottom: "12px" }}>
          <input
            type="search"
            class="search-input"
            placeholder="Search by title, tune name, or composer…"
            aria-label="Search hymn archive"
            data-testid="archive-search-input"
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          />
        </div>

        {filteredArchive.length === 0 ? (
          <div class="empty-card">
            {query.trim()
              ? `No songs matched "${query.trim()}".`
              : "No archived hymns available yet."}
          </div>
        ) : (
          <div class="song-list" data-testid="archive-song-list">
            {filteredArchive.map((song) => {
              const subtitle = [song.tune_name, song.composer].filter(Boolean).join(" · ");
              const best = snapshot.personalBests[bestKey(song.slug, snapshot.preferredPart)];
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
                      onClick={() => props.onSelectSong(song.slug)}
                    >
                      <span class="song-title">{song.title}</span>
                      {subtitle && <span class="song-subtitle">{subtitle}</span>}
                    </button>
                    {best !== undefined && <span class="best-badge">Best {Math.round(best)}%</span>}
                  </div>
                  <div class="part-chips-row">
                    <span class="part-chips-label">Part:</span>
                    {PART_NAMES.map((part) => (
                      <button
                        key={part}
                        type="button"
                        class={`part-chip ${
                          part === snapshot.preferredPart ? "part-chip-preferred" : ""
                        }`}
                        aria-label={`Rehearse ${song.title} as ${part}`}
                        onClick={() => props.onSelectSong(song.slug, part)}
                      >
                        {partShortLabel(part)}
                      </button>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
