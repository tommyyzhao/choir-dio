import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  type HomePulse,
  PART_NAMES,
  type PartName,
  type ServiceSet,
  type SongSummary,
} from "../../shared/baml.js";
import { buildEmptyPulse, ClientSession, type ClientSessionSnapshot } from "../state/session.js";
import {
  type DesignStyleSpec,
  getActiveDesignStyle,
  subscribeDesignStyle,
} from "../theme/styles.js";
import { AcousticAura, createInitialAuraReactiveState } from "./AcousticAura.js";
import { HomeView } from "./HomeView.js";
import { StageView } from "./StageView.js";

type AppRoute = { kind: "home" } | { kind: "stage"; slug: string };

function parseLocationRoute(pathname: string): AppRoute {
  const match = /^\/song\/([^/]+)\/?$/.exec(pathname);
  if (match?.[1]) {
    try {
      return { kind: "stage", slug: decodeURIComponent(match[1]) };
    } catch {
      return { kind: "stage", slug: match[1] };
    }
  }
  return { kind: "home" };
}

function formatPulseDisplayText(
  serviceLabel: string,
  total: number,
  counts: Map<PartName, number>,
): string {
  const partsText = PART_NAMES.map((part) => `${part} ${counts.get(part) ?? 0}`).join(" · ");
  return `${total} parts rehearsed for ${serviceLabel} · ${partsText}`;
}

function incrementPulseForPart(prev: HomePulse, part: PartName): HomePulse {
  const counts = new Map<PartName, number>();
  for (const item of prev.by_part) {
    counts.set(item.part, Math.max(0, item.count));
  }
  counts.set(part, (counts.get(part) ?? 0) + 1);
  const byPart = PART_NAMES.map((p) => ({ part: p, count: counts.get(p) ?? 0 }));
  const total = byPart.reduce((sum, entry) => sum + entry.count, 0);
  return {
    ...prev,
    total_parts_rehearsed: Math.max(prev.total_parts_rehearsed + 1, total),
    by_part: byPart,
    display_text: formatPulseDisplayText(prev.service_label, total, counts),
  };
}

function mergeOptimisticPulse(
  serverPulse: HomePulse,
  prev: HomePulse,
  hasOptimistic: boolean,
): HomePulse {
  if (!hasOptimistic || serverPulse.service_slug !== prev.service_slug) {
    return serverPulse;
  }
  const serverMap = new Map<PartName, number>();
  for (const item of serverPulse.by_part) {
    serverMap.set(item.part, Math.max(0, item.count));
  }
  const prevMap = new Map<PartName, number>();
  for (const item of prev.by_part) {
    prevMap.set(item.part, Math.max(0, item.count));
  }
  const mergedCounts = new Map<PartName, number>();
  for (const part of PART_NAMES) {
    mergedCounts.set(part, Math.max(serverMap.get(part) ?? 0, prevMap.get(part) ?? 0));
  }
  const byPart = PART_NAMES.map((part) => ({ part, count: mergedCounts.get(part) ?? 0 }));
  const total = byPart.reduce((sum, entry) => sum + entry.count, 0);
  return {
    ...serverPulse,
    total_parts_rehearsed: Math.max(serverPulse.total_parts_rehearsed, total),
    by_part: byPart,
    display_text: formatPulseDisplayText(serverPulse.service_label, total, mergedCounts),
  };
}

export function App() {
  const session = useMemo(() => new ClientSession(), []);
  const [snapshot, setSnapshot] = useState<ClientSessionSnapshot>(() => session.getSnapshot());
  const [designStyle, setDesignStyle] = useState<DesignStyleSpec>(() => getActiveDesignStyle());
  const [route, setRoute] = useState<AppRoute>(() => parseLocationRoute(window.location.pathname));
  const [serviceSet, setServiceSet] = useState<ServiceSet | null>(null);
  const [pulse, setPulse] = useState<HomePulse>(() => buildEmptyPulse());
  const [lastRehearsedPart, setLastRehearsedPart] = useState<PartName | null>(null);
  const [archiveSongs, setArchiveSongs] = useState<SongSummary[]>([]);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);
  const auraReactiveRef = useRef(createInitialAuraReactiveState());
  const hasLoadedHomeRef = useRef(false);
  const hasOptimisticPulseRef = useRef(false);

  useEffect(() => {
    return session.subscribe(() => {
      setSnapshot(session.getSnapshot());
    });
  }, [session]);

  useEffect(() => {
    return subscribeDesignStyle((next) => {
      setDesignStyle(next);
    });
  }, []);

  const refreshHomeData = useCallback(async () => {
    if (!hasLoadedHomeRef.current) {
      setHomeLoading(true);
    }
    setHomeError(null);
    try {
      const [homeRes, songsRes] = await Promise.all([
        session.loadHome(),
        session.searchArchive("").catch(() => ({ songs: [] as SongSummary[], query: "" })),
      ]);
      hasLoadedHomeRef.current = true;
      setServiceSet(homeRes.service_set);
      setPulse((prev) => mergeOptimisticPulse(homeRes.pulse, prev, hasOptimisticPulseRef.current));
      if (songsRes.songs.length > 0) {
        setArchiveSongs(songsRes.songs);
      } else if (homeRes.service_set) {
        const fromSet = homeRes.service_set.songs
          .map((s) => s.song)
          .filter((s): s is SongSummary => Boolean(s));
        setArchiveSongs(fromSet);
      }
    } catch (err) {
      if (!hasLoadedHomeRef.current) {
        setHomeError(err instanceof Error ? err.message : "Could not load Sunday music.");
      }
    } finally {
      setHomeLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void refreshHomeData();
  }, [refreshHomeData]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseLocationRoute(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (route.kind === "home") {
      auraReactiveRef.current.energy = 0.14;
      auraReactiveRef.current.resonance = 0;
      auraReactiveRef.current.touchPulse = 0;
    }
  }, [route.kind]);

  const navigateHome = useCallback(() => {
    if (window.location.pathname !== "/") {
      window.history.pushState(null, "", "/");
    }
    setRoute({ kind: "home" });
    void refreshHomeData();
  }, [refreshHomeData]);

  const navigateSong = useCallback(
    (slug: string, part?: PartName) => {
      if (part) {
        void session.setPreferredPart(part);
      }
      const nextUrl = `/song/${encodeURIComponent(slug)}`;
      if (window.location.pathname !== nextUrl) {
        window.history.pushState(null, "", nextUrl);
      }
      window.scrollTo(0, 0);
      setRoute({ kind: "stage", slug });
    },
    [session],
  );

  const handleRunCompleted = useCallback((part: PartName) => {
    hasOptimisticPulseRef.current = true;
    setLastRehearsedPart(part);
    setPulse((prev) => incrementPulseForPart(prev, part));
  }, []);

  const routeKey = route.kind === "stage" ? `stage:${route.slug}` : route.kind;

  return (
    <>
      <AcousticAura
        style={designStyle}
        activePart={snapshot.preferredPart}
        reactiveRef={auraReactiveRef}
      />

      {route.kind === "stage" ? (
        <div key={routeKey} class="view-stage-transition">
          <StageView
            slug={route.slug}
            session={session}
            snapshot={snapshot}
            designStyle={designStyle}
            serviceSet={serviceSet}
            allSongs={archiveSongs}
            auraReactiveRef={auraReactiveRef}
            onBack={navigateHome}
            onSwitchSong={(nextSlug) => navigateSong(nextSlug)}
            onRunCompleted={handleRunCompleted}
          />
        </div>
      ) : (
        <div key={routeKey} class="view-stage-transition">
          <HomeView
            session={session}
            snapshot={snapshot}
            designStyle={designStyle}
            serviceSet={serviceSet}
            pulse={pulse}
            mastery={snapshot.mastery}
            lastRehearsedPart={lastRehearsedPart}
            initialArchiveSongs={archiveSongs}
            loading={homeLoading}
            error={homeError}
            onSelectSong={navigateSong}
          />
        </div>
      )}
    </>
  );
}
