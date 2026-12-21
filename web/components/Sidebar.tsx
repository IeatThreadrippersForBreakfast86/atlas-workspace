import { ArrowUpRight, House, LayoutGrid, ListTree, Monitor, Smartphone, Tablet, Waypoints } from "lucide-react";
import type { Route } from "../lib/router";
import { routePath } from "../lib/router";
import { useAtlas } from "../lib/atlas-context";
import { AtlasLogo } from "./Logo";

const NAV_ITEMS: Array<{
  label: string;
  route: Route;
  icon: typeof House;
}> = [
  { label: "Overview", route: { name: "overview" }, icon: House },
  { label: "Apps", route: { name: "apps" }, icon: LayoutGrid },
  { label: "Network", route: { name: "network" }, icon: Waypoints },
  { label: "Activity", route: { name: "activity" }, icon: ListTree },
];

function isActive(current: Route, item: Route): boolean {
  if (item.name === "apps") return current.name === "apps" || current.name === "app";
  return current.name === item.name;
}

export function ScreenIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  if (kind === "phone") return <Smartphone size={size} />;
  if (kind === "tablet") return <Tablet size={size} />;
  return <Monitor size={size} />;
}

export function Sidebar({
  route,
  navigate,
}: {
  route: Route;
  navigate: (route: Route) => void;
}) {
  const { state, clientName, clientKind, staticPreview } = useAtlas();
  const snapshot = state.snapshot;
  const online = state.status === "connected";

  return (
    <aside className="sidebar">
      <a
        className="sidebar__brand"
        href="#/overview"
        onClick={(event) => {
          event.preventDefault();
          navigate({ name: "overview" });
        }}
        aria-label="Atlas home"
      >
        <AtlasLogo />
      </a>

      <div className="room-card">
        <div className="room-card__glyph" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="room-card__text">
          <span className="eyebrow">Workspace</span>
          <strong>{snapshot?.room.name ?? "Home Atlas"}</strong>
        </div>
        <span className="room-card__code" title="Room code">
          {snapshot?.room.code ?? "••••••"}
        </span>
      </div>

      <nav className="nav" aria-label="Main navigation">
        <span className="nav__label">Workspace</span>
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = isActive(route, item.route);
          return (
            <a
              key={item.label}
              href={routePath(item.route)}
              className={`nav__item${active ? " nav__item--active" : ""}`}
              aria-current={active ? "page" : undefined}
              onClick={(event) => {
                event.preventDefault();
                navigate(item.route);
              }}
            >
              <Icon size={17} strokeWidth={active ? 2.2 : 1.8} />
              <span>{item.label}</span>
              {item.label === "Network" && snapshot && snapshot.hosts.length > 0 ? (
                <span className="nav__count">{snapshot.hosts.length}</span>
              ) : null}
            </a>
          );
        })}
      </nav>

      <div className="sidebar__spacer" />

      <div className="this-screen">
        <span className="this-screen__icon">
          <ScreenIcon kind={clientKind} size={17} />
        </span>
        <div className="this-screen__text">
          <span className="eyebrow">This screen</span>
          <strong>{clientName}</strong>
        </div>
        <span
          className={`live-dot${online ? "" : " live-dot--idle"}`}
          title={online ? "Connected" : staticPreview ? "Local preview" : "Reconnecting"}
        />
      </div>

      <a
        className="sidebar__repo"
        href="https://github.com/IeatThreadrippersForBreakfast86/atlas-workspace"
        target="_blank"
        rel="noreferrer"
      >
        <span>Atlas framework</span>
        <ArrowUpRight size={14} />
      </a>
    </aside>
  );
}
