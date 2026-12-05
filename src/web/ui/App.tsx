import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import type { HomePulse, PartName, ServiceSet, SongSummary } from "../../shared/baml.js";
import { buildEmptyPulse, ClientSession, type ClientSessionSnapshot } from "../state/session.js";
import {
  type DesignStyleSpec,
  getActiveDesignStyle,
  subscribeDesignStyle,
} from "../theme/styles.js";
import { AuthModal } from "./AuthModal.js";
import { DesignContestView } from "./DesignContestView.js";
import { HomeView } from "./HomeView.js";
import { StageView } from "./StageView.js";

type AppRoute = { kind: "home" } | { kind: "stage"; slug: string } | { kind: "contest" };

function parseLocationRoute(pathname: string): AppRoute {
  if (/^\/design-contest\/?$/.test(pathname)) {
    return { kind: "contest" };
  }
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

export function App() {
  const session = useMemo(() => new ClientSession(), []);
  const [snapshot, setSnapshot] = useState<ClientSessionSnapshot>(() => session.getSnapshot());
  const [designStyle, setDesignStyle] = useState<DesignStyleSpec>(() => getActiveDesignStyle());
  const [route, setRoute] = useState<AppRoute>(() => parseLocationRoute(window.location.pathname));
  const [serviceSet, setServiceSet] = useState<ServiceSet | null>(null);
  const [pulse, setPulse] = useState<HomePulse>(() => buildEmptyPulse());
  const [archiveSongs, setArchiveSongs] = useState<SongSummary[]>([]);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);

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
    setHomeLoading(true);
    setHomeError(null);
    try {
      const [homeRes, songsRes] = await Promise.all([
        session.loadHome(),
        session.searchArchive("").catch(() => ({ songs: [] as SongSummary[], query: "" })),
      ]);
      setServiceSet(homeRes.service_set);
      setPulse(homeRes.pulse);
      if (songsRes.songs.length > 0) {
        setArchiveSongs(songsRes.songs);
      } else if (homeRes.service_set) {
        const fromSet = homeRes.service_set.songs
          .map((s) => s.song)
          .filter((s): s is SongSummary => Boolean(s));
        setArchiveSongs(fromSet);
      }
    } catch (err) {
      setHomeError(err instanceof Error ? err.message : "Could not load Sunday music.");
    } finally {
      setHomeLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (route.kind === "contest") return;
    void refreshHomeData();
    void session.loadMe().catch(() => undefined);
  }, [refreshHomeData, route.kind, session]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseLocationRoute(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigateHome = useCallback(() => {
    if (window.location.pathname !== "/") {
      window.history.pushState(null, "", "/");
    }
    setRoute({ kind: "home" });
    void refreshHomeData();
  }, [refreshHomeData]);

  const navigateContest = useCallback(() => {
    if (window.location.pathname !== "/design-contest") {
      window.history.pushState(null, "", "/design-contest");
    }
    setRoute({ kind: "contest" });
  }, []);

  const navigateSong = useCallback(
    (slug: string, part?: PartName) => {
      if (part) {
        void session.setPreferredPart(part);
      }
      const nextUrl = `/song/${encodeURIComponent(slug)}`;
      if (window.location.pathname !== nextUrl) {
        window.history.pushState(null, "", nextUrl);
      }
      setRoute({ kind: "stage", slug });
    },
    [session],
  );

  const routeKey = route.kind === "stage" ? `stage:${route.slug}` : route.kind;

  if (route.kind === "contest") {
    return (
      <div key={routeKey} class="view-stage-transition">
        <DesignContestView onBack={navigateHome} />
      </div>
    );
  }

  if (route.kind === "stage") {
    return (
      <>
        <div key={routeKey} class="view-stage-transition">
          <StageView
            slug={route.slug}
            session={session}
            snapshot={snapshot}
            designStyle={designStyle}
            serviceSet={serviceSet}
            onBack={navigateHome}
            onSwitchSong={(nextSlug) => navigateSong(nextSlug)}
          />
        </div>
        <AuthModal
          open={authOpen}
          session={session}
          snapshot={snapshot}
          onClose={() => setAuthOpen(false)}
        />
      </>
    );
  }

  return (
    <>
      <div key={routeKey} class="view-stage-transition">
        <HomeView
          session={session}
          snapshot={snapshot}
          designStyle={designStyle}
          serviceSet={serviceSet}
          pulse={pulse}
          initialArchiveSongs={archiveSongs}
          loading={homeLoading}
          error={homeError}
          onSelectSong={navigateSong}
          onOpenAuth={() => setAuthOpen(true)}
          onOpenDesignContest={navigateContest}
        />
      </div>
      <AuthModal
        open={authOpen}
        session={session}
        snapshot={snapshot}
        onClose={() => setAuthOpen(false)}
      />
    </>
  );
}
