import type { MouseEvent as ReactMouseEvent } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Code2,
  Cpu,
  Image as ImageIcon,
  Plus,
  ShieldCheck,
  Sigma,
  Sparkles,
  UserPlus,
  WandSparkles,
  Waypoints,
} from "lucide-react";
import type { HostView } from "../../src/protocol";
import { useAtlas } from "../lib/atlas-context";
import { formatBytes, formatMs, truncate } from "../lib/format";
import { isPrime, numberSequence } from "../lib/primes";
import type { Route } from "../lib/router";
import { EventList } from "./EventList";
import { ScreenIcon } from "./Sidebar";

interface OverviewProps {
  navigate: (route: Route) => void;
  onInvite: () => void;
}

function sortedHosts(hosts: HostView[]): HostView[] {
  return [...hosts].sort(
    (a, b) =>
      a.load.activeJobs * 100 + a.load.cpuPercent - (b.load.activeJobs * 100 + b.load.cpuPercent),
  );
}

function FabricMap({
  host,
  clientName,
  clientKind,
  code,
  screenCount,
  onAddHost,
}: {
  host?: HostView;
  clientName: string;
  clientKind: string;
  code: string;
  screenCount: number;
  onAddHost: () => void;
}) {
  return (
    <div className="fabric">
      <div className="fabric__top">
        <span className="fabric__room">
          <span className={`live-dot${host ? "" : " live-dot--idle"}`} />
          ROOM {code}
        </span>
        <span className="fabric__mode">{host ? "LOCAL LINK ACTIVE" : "LOCAL FALLBACK"}</span>
      </div>

      <div className="fabric__map">
        <div className="fabric-node fabric-node--screen">
          <span className="fabric-node__icon">
            <ScreenIcon kind={clientKind} size={18} />
          </span>
          <span className="eyebrow">This screen</span>
          <strong>{clientName}</strong>
          <span className="fabric-node__meta">display · touch · input</span>
        </div>

        <div className={`fabric-link${host ? " fabric-link--active" : ""}`} aria-hidden="true">
          <div className="fabric-track">
            <span className="fabric-track__label">job</span>
            <span className="fabric-rail">
              <i />
              <i />
              <i />
            </span>
          </div>
          <div className="fabric-track fabric-track--back">
            <span className="fabric-rail fabric-rail--back">
              <i />
              <i />
            </span>
            <span className="fabric-track__label">result</span>
          </div>
        </div>

        {host ? (
          <div className="fabric-node fabric-node--host">
            <span className="fabric-node__icon">
              <Cpu size={18} />
            </span>
            <span className="eyebrow">Compute host</span>
            <strong>{host.name}</strong>
            <span className="fabric-node__meta">
              {host.threads} threads · {formatBytes(host.memoryBytes)}
            </span>
          </div>
        ) : (
          <button type="button" className="fabric-node fabric-node--add" onClick={onAddHost}>
            <span className="fabric-node__icon">
              <Plus size={18} />
            </span>
            <span className="eyebrow">No host yet</span>
            <strong>Add a computer</strong>
            <span className="fabric-node__meta">lend its spare power</span>
          </button>
        )}
      </div>

      <div className="fabric__chips">
        <span>
          <Cpu size={13} />
          {host ? truncate(host.cpuModel.replace(/\s*\((R|TM)\)|\s+CPU\b|@.*$/gi, "").trim(), 28) : "Add a host to offload"}
        </span>
        <span>
          <Sparkles size={13} />
          {host
            ? `${host.latencyMs !== null ? formatMs(host.latencyMs) : "measuring"} link`
            : "runs on this device"}
        </span>
        <span>
          <Waypoints size={13} />
          {screenCount} {screenCount === 1 ? "screen" : "screens"}
        </span>
      </div>
    </div>
  );
}

function hostStatusLine(hosts: HostView[]): { label: string; ready: boolean } {
  if (hosts.length === 0) return { label: "Local fallback", ready: false };
  return {
    label: hosts.length === 1 ? `${hosts[0].name} ready` : `${hosts.length} hosts ready`,
    ready: true,
  };
}

export function Overview({ navigate, onInvite }: OverviewProps) {
  const { state, clientName, clientKind, staticPreview } = useAtlas();
  const snapshot = state.snapshot;
  if (!snapshot) return null;

  const hosts = sortedHosts(snapshot.hosts);
  const clients = snapshot.clients;
  const primaryHost = hosts[0];
  const totalThreads = hosts.reduce((sum, host) => sum + host.threads, 0);
  const totalMemory = hosts.reduce((sum, host) => sum + host.memoryBytes, 0);
  const finishedJobs = snapshot.jobs.filter((job) => job.status === "done").length;
  const hostState = hostStatusLine(hosts);

  const go = (route: Route) => (event: ReactMouseEvent) => {
    event.preventDefault();
    navigate(route);
  };

  return (
    <div className="page page--overview">
      <section className="hero">
        <div className="hero__copy">
          <span className="hero__kicker">
            <span className="live-dot" />
            Local compute fabric
            <span className="hero__kicker-sep">/</span>
            v0.1
          </span>
          <h1>
            Your phone has a screen.
            <span className="hero__serif">Now it has a workstation.</span>
          </h1>
          <p className="hero__lead">
            Atlas wraps your apps on your phone. The interface stays in your hand. The heavy work
            runs on a computer on the same network.
          </p>
          <div className="hero__actions">
            <a
              className="btn btn--primary btn--lg"
              href="#/app/pixel-lab"
              onClick={go({ name: "app", appId: "pixel-lab" })}
            >
              <WandSparkles size={17} />
              Open Pixel Lab
              <ArrowUpRight size={16} />
            </a>
            <a
              className="btn btn--ghost btn--lg"
              href="#/network"
              onClick={go({ name: "network" })}
            >
              <Waypoints size={17} />
              See the network
            </a>
          </div>
          <ul className="hero__points">
            <li>
              <ShieldCheck size={15} /> Display stays on this device
            </li>
            <li>
              <ShieldCheck size={15} /> Jobs use your own hardware
            </li>
            <li>
              <ShieldCheck size={15} /> No cloud account
            </li>
          </ul>
        </div>

        <FabricMap
          host={primaryHost}
          clientName={clientName}
          clientKind={clientKind}
          code={snapshot.room.code}
          screenCount={clients.length}
          onAddHost={() => navigate({ name: "network" })}
        />
      </section>

      <section className="stat-strip" aria-label="Workspace summary">
        <div className="stat">
          <span className="stat__icon">
            <Cpu size={16} />
          </span>
          <div className="stat__body">
            <strong>
              {hosts.length}
              <small>{hosts.length === 1 ? "host" : "hosts"}</small>
            </strong>
            <span className="stat__label">Online now</span>
            <span className="stat__sub">{primaryHost ? primaryHost.name : "Add a computer"}</span>
          </div>
        </div>
        <div className="stat">
          <span className="stat__icon">
            <Sparkles size={16} />
          </span>
          <div className="stat__body">
            <strong>
              {totalThreads}
              <small>threads</small>
            </strong>
            <span className="stat__label">Ready to compute</span>
            <span className="stat__sub">{hosts.length > 0 ? "across your hosts" : "local mode only"}</span>
          </div>
        </div>
        <div className="stat">
          <span className="stat__icon">
            <Waypoints size={16} />
          </span>
          <div className="stat__body">
            <strong>
              {totalMemory > 0 ? formatBytes(totalMemory).replace(" ", "") : "—"}
            </strong>
            <span className="stat__label">Memory pool</span>
            <span className="stat__sub">{hosts.length > 0 ? "host RAM you own" : "no host memory yet"}</span>
          </div>
        </div>
        <div className="stat">
          <span className="stat__icon">
            <WandSparkles size={16} />
          </span>
          <div className="stat__body">
            <strong>
              {finishedJobs}
              <small>done</small>
            </strong>
            <span className="stat__label">Jobs finished</span>
            <span className="stat__sub">{snapshot.jobs.length} in this session</span>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Wrapped apps</span>
            <h2>Pick something to offload.</h2>
          </div>
          <a className="link-more" href="#/apps" onClick={go({ name: "apps" })}>
            All apps <ArrowRight size={15} />
          </a>
        </div>

        <div className="app-grid">
          <a
            className="app-card"
            href="#/app/pixel-lab"
            onClick={go({ name: "app", appId: "pixel-lab" })}
          >
            <div className="app-card__art app-card__art--pixel">
              <img className="app-card__img" src="./sample-lake.svg" alt="" />
              <img
                className="app-card__img app-card__img--treated"
                src="./sample-lake.svg"
                alt=""
                aria-hidden="true"
              />
              <span className="app-card__split" aria-hidden="true" />
              <span className="app-card__tag app-card__tag--left">Original</span>
              <span className="app-card__tag app-card__tag--right">Dusk</span>
              <span className="app-card__badge">
                <WandSparkles size={12} /> image.effect
              </span>
            </div>
            <div className="app-card__body">
              <div className="app-card__title-row">
                <span className="app-icon app-icon--lime">
                  <ImageIcon size={18} />
                </span>
                <h3>Pixel Lab</h3>
                <ArrowUpRight size={18} className="app-card__arrow" />
              </div>
              <p>
                Turn a flat photo into a finished frame. Change the light, grain and mood without
                heating up your phone.
              </p>
              <div className="app-card__foot">
                <span className={`mini-status${hostState.ready ? " mini-status--ready" : ""}`}>
                  <span className={`live-dot${hostState.ready ? "" : " live-dot--idle"}`} />
                  {hostState.label}
                </span>
                <span className="app-card__meta">Image · 1 job</span>
              </div>
            </div>
          </a>

          <a
            className="app-card"
            href="#/app/compute-lab"
            onClick={go({ name: "app", appId: "compute-lab" })}
          >
            <div className="app-card__art app-card__art--prime">
              <div className="prime-field" aria-hidden="true">
                {numberSequence(2, 65).map((value) => (
                  <span key={value} className={isPrime(value) ? "is-prime" : ""}>
                    {value}
                  </span>
                ))}
              </div>
              <div className="prime-art__readout">
                <span>PRIMES ≤ 15,000,000</span>
                <strong>970,704</strong>
              </div>
              <span className="app-card__badge">
                <Sigma size={12} /> compute.primes
              </span>
            </div>
            <div className="app-card__body">
              <div className="app-card__title-row">
                <span className="app-icon app-icon--orange">
                  <Sigma size={18} />
                </span>
                <h3>Prime Sprint</h3>
                <ArrowUpRight size={18} className="app-card__arrow" />
              </div>
              <p>
                Put a big number under stress. Count every prime up to the limit and race your
                host against this device.
              </p>
              <div className="app-card__foot">
                <span className={`mini-status${hostState.ready ? " mini-status--ready" : ""}`}>
                  <span className={`live-dot${hostState.ready ? "" : " live-dot--idle"}`} />
                  {hostState.label}
                </span>
                <span className="app-card__meta">Compute · 1 job</span>
              </div>
            </div>
          </a>

          <a className="app-card app-card--dev" href="#/apps" onClick={go({ name: "apps" })}>
            <div className="app-card__art app-card__art--code">
              <div className="code-window" aria-hidden="true">
                <div className="code-window__bar">
                  <i />
                  <i />
                  <i />
                  <span>my-app.ts</span>
                </div>
                <pre>
                  <span className="c-dim">export const</span> app ={"\n"}
                  {"  "}atlas.<span className="c-accent">wrap</span>({"{"}
                  {"\n"}
                  {"    "}id: <span className="c-string">"my-app"</span>,{"\n"}
                  {"    "}tasks: {"{"} <span className="c-dim">heavy</span> {"}"}
                  {"\n"}
                  {"  "}
                  {"}"});
                </pre>
              </div>
              <span className="app-card__badge app-card__badge--plain">
                <Code2 size={12} /> @atlas/sdk
              </span>
            </div>
            <div className="app-card__body">
              <div className="app-card__title-row">
                <span className="app-icon app-icon--blue">
                  <Code2 size={18} />
                </span>
                <h3>Wrap your own</h3>
                <ArrowUpRight size={18} className="app-card__arrow" />
              </div>
              <p>
                Describe a compute task once. Atlas sends it to a host, relays progress, and falls
                back to this device when needed.
              </p>
              <div className="app-card__foot">
                <span className="mini-status">
                  <span className="mini-status__square" />
                  Framework
                </span>
                <span className="app-card__meta">TypeScript · SDK</span>
              </div>
            </div>
          </a>
        </div>
      </section>

      <div className="overview-lower">
        <section className="panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">Your fabric</span>
              <h2>Who is in the room</h2>
            </div>
            {staticPreview ? null : (
              <button type="button" className="btn btn--outline btn--sm" onClick={onInvite}>
                <UserPlus size={14} /> Invite
              </button>
            )}
          </div>

          {hosts.length > 0 ? (
            <div className="host-mini-list">
              {hosts.map((host) => (
                <div className="host-mini" key={host.id}>
                  <span className="host-mini__icon">
                    <Cpu size={18} />
                  </span>
                  <div className="host-mini__body">
                    <div className="host-mini__title">
                      <strong>{host.name}</strong>
                      <span className="pill pill--lime">Host</span>
                    </div>
                    <span className="host-mini__specs">
                      {host.threads} threads · {formatBytes(host.memoryBytes)} ·{" "}
                      {truncate(host.cpuModel, 34)}
                    </span>
                  </div>
                  <div className="host-mini__stat">
                    <strong>{host.latencyMs !== null ? formatMs(host.latencyMs) : "—"}</strong>
                    <span>link</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <button
              type="button"
              className="empty-host"
              onClick={() => navigate({ name: "network" })}
            >
              <span className="empty-host__icon">
                <Plus size={19} />
              </span>
              <span>
                <strong>No compute host is online</strong>
                <small>Apps still run on this device. Add a computer to offload the work.</small>
              </span>
              <ArrowRight size={17} />
            </button>
          )}

          <div className="client-strip">
            <span className="eyebrow">Screens in this room</span>
            <div className="client-chips">
              {clients.map((client) => (
                <span
                  key={client.id}
                  className={`client-chip${client.id === state.clientId ? " client-chip--me" : ""}`}
                >
                  <ScreenIcon kind={client.kind} size={14} />
                  <span>{client.name}</span>
                  {client.id === state.clientId ? <em>this screen</em> : null}
                </span>
              ))}
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">Live log</span>
              <h2>Recent activity</h2>
            </div>
            <button type="button" className="link-more" onClick={() => navigate({ name: "activity" })}>
              All <ArrowRight size={15} />
            </button>
          </div>
          <EventList events={snapshot.events} limit={5} />
        </section>
      </div>
    </div>
  );
}
