import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowRight, House, Info, LayoutGrid, ListTree, LoaderCircle, Waypoints } from "lucide-react";
import { useAtlas } from "./lib/atlas-context";
import { routeKey, routePath, useRoute, type Route } from "./lib/router";
import { ActivityView } from "./components/ActivityView";
import { AppsView } from "./components/AppsView";
import { ComputeLab } from "./components/ComputeLab";
import { ImageLab } from "./components/ImageLab";
import { InviteModal } from "./components/InviteModal";
import { AtlasLogo } from "./components/Logo";
import { NetworkView } from "./components/NetworkView";
import { Overview } from "./components/Overview";
import { PairingScreen } from "./components/PairingScreen";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";

const MOBILE_ITEMS: Array<{ label: string; route: Route; icon: typeof House; matches: string[] }> = [
  { label: "Home", route: { name: "overview" }, icon: House, matches: ["overview"] },
  { label: "Apps", route: { name: "apps" }, icon: LayoutGrid, matches: ["apps", "app"] },
  { label: "Network", route: { name: "network" }, icon: Waypoints, matches: ["network"] },
  { label: "Activity", route: { name: "activity" }, icon: ListTree, matches: ["activity"] },
];

const FATAL_INVITE_CODES = new Set(["ROOM_NOT_FOUND", "PROTOCOL_MISMATCH", "ROOM_FULL"]);

function MobileNav({ route, navigate }: { route: Route; navigate: (route: Route) => void }) {
  return (
    <nav className="mobile-nav" aria-label="Mobile navigation">
      {MOBILE_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.matches.includes(route.name);
        return (
          <a
            key={item.label}
            href={routePath(item.route)}
            className={`mobile-nav__item${active ? " mobile-nav__item--active" : ""}`}
            aria-current={active ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate(item.route);
            }}
          >
            <Icon size={19} strokeWidth={active ? 2.3 : 1.8} />
            <span>{item.label}</span>
          </a>
        );
      })}
    </nav>
  );
}

function Splash({ error }: { error?: string }) {
  return (
    <div className="splash">
      <div className="splash__glow" aria-hidden="true" />
      <div className="splash__card">
        <AtlasLogo />
        <span className="splash__spinner">
          <LoaderCircle size={22} className="spin" />
        </span>
        <h1>Finding your workspace…</h1>
        <p>{error ?? "Talking to the Atlas hub on this network."}</p>
      </div>
    </div>
  );
}

function FatalInvite({
  homeUrl,
  appMode = false,
  onReconnectHome,
}: {
  homeUrl: string;
  appMode?: boolean;
  onReconnectHome?: () => void;
}) {
  return (
    <div className="splash">
      <div className="splash__glow" aria-hidden="true" />
      <div className="fatal-card">
        <AtlasLogo />
        <span className="eyebrow">Invite not valid</span>
        <h1>
          {appMode
            ? "This room code no longer matches this hub."
            : "This invite link does not match this hub."}
        </h1>
        <p>
          {appMode
            ? "The hub may have restarted with a new room code. Reconnect to join its home room again."
            : "Room codes change when the hub restarts, or when a different workspace is running. Ask for a fresh link, or open the hub's home workspace."}
        </p>
        <div className="fatal-card__actions">
          {appMode ? (
            <button type="button" className="btn btn--primary btn--lg" onClick={onReconnectHome}>
              Reconnect to this hub <ArrowRight size={16} />
            </button>
          ) : (
            <a className="btn btn--primary btn--lg" href={homeUrl}>
              Open home workspace <ArrowRight size={16} />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const { state, client, homeUrl, staticPreview, appMode, reconnectHome } = useAtlas();
  const [route, navigate] = useRoute();
  const [inviteOpen, setInviteOpen] = useState(false);
  const key = routeKey(route);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [key]);

  const openInvite = useCallback(() => setInviteOpen(true), []);
  const closeInvite = useCallback(() => setInviteOpen(false), []);

  const fatalError = state.error && FATAL_INVITE_CODES.has(state.error.code) ? state.error : null;
  if (fatalError && !appMode) {
    return <FatalInvite homeUrl={homeUrl} />;
  }
  if (fatalError && appMode && state.snapshot) {
    return <FatalInvite homeUrl={homeUrl} appMode onReconnectHome={reconnectHome} />;
  }
  if (!state.snapshot) {
    if (appMode) return <PairingScreen />;
    return <Splash error={state.error?.message} />;
  }

  let view: ReactNode;
  switch (route.name) {
    case "overview":
      view = <Overview navigate={navigate} onInvite={openInvite} />;
      break;
    case "apps":
      view = <AppsView navigate={navigate} />;
      break;
    case "network":
      view = <NetworkView />;
      break;
    case "activity":
      view = <ActivityView />;
      break;
    case "app": {
      const action = route.appId === "pixel-lab" ? "image.effect" : "compute.primes";
      const hosts = client.hostsFor(route.appId, action);
      view =
        route.appId === "pixel-lab" ? (
          <ImageLab hosts={hosts} navigate={navigate} />
        ) : (
          <ComputeLab hosts={hosts} navigate={navigate} />
        );
      break;
    }
  }

  return (
    <div className="app-shell">
      <Sidebar route={route} navigate={navigate} />
      <div className="app-main">
        <TopBar route={route} onInvite={openInvite} />
        {staticPreview ? (
          <div className="preview-bar" role="status">
            <Info size={14} />
            <span>
              Static preview on GitHub Pages. Apps run on this device. To lend a computer's power,
              run the workspace from the repository.
            </span>
          </div>
        ) : null}
        {state.status === "reconnecting" || state.status === "connecting" ? (
          <div className="reconnect-bar" role="status">
            <LoaderCircle size={14} className="spin" />
            <span>Connection to the hub was lost. Reconnecting…</span>
          </div>
        ) : null}
        <main className="content" key={key}>
          {view}
        </main>
        <MobileNav route={route} navigate={navigate} />
      </div>
      <InviteModal open={inviteOpen} onClose={closeInvite} />
    </div>
  );
}
