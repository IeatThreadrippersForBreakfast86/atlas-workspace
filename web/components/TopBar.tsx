import { Cpu, LoaderCircle, UserPlus, Wifi } from "lucide-react";
import { useAtlas } from "../lib/atlas-context";
import type { Route } from "../lib/router";
import { AtlasLogo } from "./Logo";

function pageTitle(route: Route): { crumb: string; title: string } {
  switch (route.name) {
    case "overview":
      return { crumb: "Workspace", title: "Overview" };
    case "apps":
      return { crumb: "Workspace", title: "Apps" };
    case "network":
      return { crumb: "Workspace", title: "Network" };
    case "activity":
      return { crumb: "Workspace", title: "Activity" };
    case "app":
      return { crumb: "Apps", title: route.appId === "pixel-lab" ? "Pixel Lab" : "Prime Sprint" };
  }
}

export function TopBar({ route, onInvite }: { route: Route; onInvite: () => void }) {
  const { state, staticPreview } = useAtlas();
  const hosts = state.snapshot?.hosts ?? [];
  const { crumb, title } = pageTitle(route);
  const reconnecting = state.status === "reconnecting" || state.status === "connecting";

  return (
    <header className="topbar">
      <div className="topbar__mobile-brand">
        <AtlasLogo tag={false} />
      </div>
      <div className="topbar__title">
        <span className="topbar__crumb">{crumb}</span>
        <span className="topbar__slash">/</span>
        <span className="topbar__page">{title}</span>
      </div>

      <div className="topbar__actions">
        {reconnecting ? (
          <span className="status-pill status-pill--warn">
            <LoaderCircle size={13} className="spin" />
            <span>Reconnecting</span>
          </span>
        ) : hosts.length > 0 ? (
          <span className="status-pill status-pill--ready" title="A compute host is ready">
            <span className="live-dot" />
            <Cpu size={13} />
            <span className="status-pill__text">
              {hosts.length === 1 ? `${hosts[0].name} ready` : `${hosts.length} hosts ready`}
            </span>
          </span>
        ) : (
          <span className="status-pill status-pill--muted" title="No compute host is online">
            <Wifi size={13} />
            <span className="status-pill__text">Local mode</span>
          </span>
        )}
        {staticPreview ? null : (
          <button type="button" className="btn btn--outline btn--sm" onClick={onInvite}>
            <UserPlus size={15} />
            <span>Invite</span>
          </button>
        )}
      </div>
    </header>
  );
}

