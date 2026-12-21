import {
  Check,
  Copy,
  Cpu,
  Link2,
  Plus,
  Radio,
  Smartphone,
  Terminal,
  Waypoints,
} from "lucide-react";
import type { HostView } from "../../src/protocol";
import { useAtlas } from "../lib/atlas-context";
import { copyToClipboard } from "../lib/clipboard";
import { formatBytes, formatClock, formatMs, formatPercent, platformLabel, truncate } from "../lib/format";
import { useToast } from "../lib/toast";
import { LinkCheckPanel } from "./LinkCheckPanel";
import { ScreenIcon } from "./Sidebar";

function Meter({
  label,
  value,
  display,
  tone,
}: {
  label: string;
  value: number;
  display: string;
  tone: "lime" | "blue" | "orange";
}) {
  const width = Math.min(100, Math.max(0, value));
  return (
    <div className="meter">
      <div className="meter__head">
        <span>{label}</span>
        <strong>{display}</strong>
      </div>
      <div className="meter__track">
        <span className={`meter__fill meter__fill--${tone}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function HostCard({ host }: { host: HostView }) {
  const memUsed =
    host.memoryBytes > 0 ? (1 - host.load.freeMemoryBytes / host.memoryBytes) * 100 : 0;
  const slots = host.maxJobs > 0 ? (host.load.activeJobs / host.maxJobs) * 100 : 0;

  return (
    <article className="host-card">
      <div className="host-card__head">
        <span className="host-card__icon">
          <Cpu size={20} />
        </span>
        <div className="host-card__title">
          <strong>{host.name}</strong>
          <span>
            Compute host · connected {formatClock(host.connectedAt)}
          </span>
        </div>
        <span className="pill pill--lime">
          <span className="live-dot" /> Online
        </span>
      </div>

      <div className="host-card__cpu">
        <span className="eyebrow">Processor</span>
        <strong title={host.cpuModel}>{truncate(host.cpuModel, 54)}</strong>
      </div>

      <dl className="host-specs">
        <div>
          <dt>Threads</dt>
          <dd>{host.threads}</dd>
        </div>
        <div>
          <dt>Memory</dt>
          <dd>{formatBytes(host.memoryBytes)}</dd>
        </div>
        <div>
          <dt>Graphics</dt>
          <dd title={host.gpu ?? "Not reported"}>{host.gpu ? truncate(host.gpu, 22) : "Not reported"}</dd>
        </div>
        <div>
          <dt>Link time</dt>
          <dd>{host.latencyMs !== null ? formatMs(host.latencyMs) : "Measuring…"}</dd>
        </div>
        <div>
          <dt>Job slots</dt>
          <dd>
            {host.load.activeJobs} / {host.maxJobs} active
          </dd>
        </div>
        <div>
          <dt>Runtime</dt>
          <dd>
            {platformLabel(host.platform)} {host.arch} · Node {host.nodeVersion}
          </dd>
        </div>
      </dl>

      <div className="host-card__meters">
        <Meter label="CPU busy" value={host.load.cpuPercent} display={formatPercent(host.load.cpuPercent)} tone="lime" />
        <Meter label="Memory in use" value={memUsed} display={formatPercent(memUsed)} tone="blue" />
        <Meter
          label="Job slots"
          value={slots}
          display={`${host.load.activeJobs} of ${host.maxJobs}`}
          tone="orange"
        />
      </div>

      <div className="host-card__foot">
        <span>
          <Radio size={13} /> Kernels: {host.actions.join(", ")}
        </span>
        <code>{host.id}</code>
      </div>
    </article>
  );
}

export function NetworkView() {
  const { state, inviteUrl, homeUrl, agentHubUrl, staticPreview } = useAtlas();
  const notify = useToast();
  const snapshot = state.snapshot;
  if (!snapshot) return null;

  const { hosts, clients, room } = snapshot;
  const repoUrl = "https://github.com/IeatThreadrippersForBreakfast86/atlas-workspace";
  const agentCommand = `npm run agent -- --hub ${agentHubUrl} --room ${room.code}`;
  const setupLines = staticPreview
    ? [
        `git clone ${repoUrl}.git`,
        "cd atlas-workspace && npm install && npm run build",
        "npm run demo",
      ]
    : [
        `git clone ${repoUrl}.git`,
        "cd atlas-workspace && npm install && npm run build",
        agentCommand,
      ];

  const copy = async (text: string, message: string) => {
    const ok = await copyToClipboard(text);
    notify(ok ? message : "Copy failed. Select the text and copy it by hand.");
  };

  return (
    <div className="page page--network">
      <header className="page-head">
        <span className="eyebrow">Network</span>
        <h1 className="page-head__title">
          The room, <span className="serif-accent">end to end.</span>
        </h1>
        <p className="page-head__lead">
          Every screen and host in this workspace. Invite another device, or lend a computer's
          spare power to the room.
        </p>
      </header>

      {staticPreview ? (
        <section className="invite-panel">
          <div className="invite-panel__main">
            <span className="eyebrow">
              <Link2 size={13} /> Static preview
            </span>
            <h2>This page is hosted on GitHub Pages.</h2>
            <p>
              GitHub Pages serves files only. It cannot run the Atlas hub, and a secure page cannot
              open a plain local WebSocket. The demo apps fall back to a worker on this device. Run
              the workspace on your computer to use host jobs.
            </p>
          </div>

          <ol className="invite-panel__steps">
            <li>
              <span className="step-num">1</span>
              <div>
                <strong>Run Atlas on a computer</strong>
                <span>
                  Clone the repo, run npm install and npm run build, then npm run demo. The hub
                  prints a local URL and a network URL.
                </span>
              </div>
            </li>
            <li>
              <span className="step-num">2</span>
              <div>
                <strong>Open the hub URL on your phone</strong>
                <span>
                  Use the network URL when the phone is on the same Wi-Fi. That page is the full
                  workspace.
                </span>
              </div>
            </li>
            <li>
              <span className="step-num">3</span>
              <div>
                <strong>Open Pixel Lab or Prime Sprint</strong>
                <span>Jobs go to the host. Invite links point at your hub.</span>
              </div>
            </li>
          </ol>
        </section>
      ) : (
      <section className="invite-panel">
        <div className="invite-panel__main">
          <span className="eyebrow">
            <Link2 size={13} /> Invite a screen
          </span>
          <h2>Open this room on another device.</h2>
          <p>
            Send this link to a phone or tablet. It joins the same room, shows the same fabric, and
            can send jobs to every host here.
          </p>
          <div className="copy-field copy-field--large">
            <span className="copy-field__icon">
              <Smartphone size={15} />
            </span>
            <input
              readOnly
              value={inviteUrl || homeUrl}
              onFocus={(event) => event.currentTarget.select()}
              aria-label="Invite link"
            />
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => void copy(inviteUrl, "Invite link copied")}
            >
              <Copy size={14} /> Copy invite
            </button>
          </div>
          <div className="invite-panel__code-row">
            <span className="eyebrow">Room code</span>
            <strong className="invite-code invite-code--large">{room.code}</strong>
            <button
              type="button"
              className="text-btn"
              onClick={() => void copy(room.code, "Room code copied")}
            >
              <Copy size={13} /> Copy code
            </button>
          </div>
        </div>

        <ol className="invite-panel__steps">
          <li>
            <span className="step-num">1</span>
            <div>
              <strong>Open the link on the phone</strong>
              <span>Same Wi-Fi gives the fastest, fully local link.</span>
            </div>
          </li>
          <li>
            <span className="step-num">2</span>
            <div>
              <strong>Start the agent on a computer</strong>
              <span>The command is below. It takes one copy and paste.</span>
            </div>
          </li>
          <li>
            <span className="step-num">3</span>
            <div>
              <strong>Open an app on either screen</strong>
              <span>Atlas sends the heavy work to the least busy host.</span>
            </div>
          </li>
        </ol>
      </section>
      )}

      {!staticPreview ? <LinkCheckPanel /> : null}

      <section className="section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Compute hosts</span>
            <h2>{hosts.length > 0 ? `${hosts.length} ${hosts.length === 1 ? "computer" : "computers"} lending power` : "No computers lending power yet"}</h2>
          </div>
          <span className="pill pill--muted">
            <Waypoints size={13} /> {room.name}
          </span>
        </div>

        {hosts.length > 0 ? (
          <div className="host-grid">
            {hosts.map((host) => (
              <HostCard key={host.id} host={host} />
            ))}
          </div>
        ) : (
          <div className="empty-panel">
            <span className="empty-panel__icon">
              <Plus size={22} />
            </span>
            <div>
              <strong>Apps still work without a host.</strong>
              <p>
                They run in a worker on this device. Start the agent on any computer to lend its
                threads and memory to the room, then open an app again.
              </p>
            </div>
          </div>
        )}
      </section>

      <section className="agent-card">
        <div className="agent-card__copy">
          <span className="eyebrow">
            <Terminal size={13} /> {staticPreview ? "Run Atlas locally" : "Add a computer"}
          </span>
          <h2>
            {staticPreview
              ? "One command starts a hub and a host."
              : "One command turns a computer into a host."}
          </h2>
          <p>
            {staticPreview
              ? "npm run demo starts the Atlas hub and a host agent on one computer, then prints the URLs. Open a printed URL for the full workspace with host jobs. Each job runs in a worker thread."
              : "The agent reads the CPU, memory and GPU, opens a WebSocket to this hub, and waits for work. Each job runs in its own worker thread with a memory ceiling."}
          </p>
          <ul className="tick-list">
            <li>
              <Check size={15} /> Advertises its real hardware specs to the room
            </li>
            <li>
              <Check size={15} /> Sends CPU, memory and job-slot load every 3 seconds
            </li>
            <li>
              <Check size={15} /> Reconnects by itself if the hub restarts
            </li>
          </ul>
        </div>
        <div className="agent-card__code">
          <div className="code-box">
            <div className="code-box__top">
              <span>
                <Terminal size={13} /> {staticPreview ? "On your computer" : "On the host computer"}
              </span>
              <button
                type="button"
                className="code-box__copy"
                onClick={() => void copy(agentCommand, "Agent command copied")}
              >
                <Copy size={13} /> Copy agent command
              </button>
            </div>
            <pre>
              {setupLines.map((line, index) => (
                <code key={line} className={index === setupLines.length - 1 ? "is-focus" : ""}>
                  <span className="code-prompt">{index === 2 ? "▸" : "$"}</span> {line}
                </code>
              ))}
            </pre>
          </div>
          <p className="agent-card__hint">
            New computer?{" "}
            <a href={repoUrl} target="_blank" rel="noreferrer">
              Clone the repo
            </a>{" "}
            first. On Windows, macOS or Linux with Node 22 or newer.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div>
            <span className="eyebrow">Screens</span>
            <h2>{clients.length} {clients.length === 1 ? "screen" : "screens"} in this room</h2>
          </div>
        </div>
        <div className="screen-grid">
          {clients.map((client) => {
            const me = client.id === state.clientId;
            return (
              <div key={client.id} className={`screen-card${me ? " screen-card--me" : ""}`}>
                <span className="screen-card__icon">
                  <ScreenIcon kind={client.kind} size={18} />
                </span>
                <div className="screen-card__body">
                  <div className="screen-card__title">
                    <strong>{client.name}</strong>
                    {me ? <span className="pill pill--lime">This screen</span> : null}
                  </div>
                  <span>
                    {client.kind === "phone"
                      ? "Phone"
                      : client.kind === "tablet"
                        ? "Tablet"
                        : client.platform?.startsWith("Atlas app")
                          ? "Computer"
                          : "Browser"}
                    {client.platform ? ` · ${client.platform}` : ""} · joined {formatClock(client.joinedAt)}
                  </span>
                </div>
                <span className="live-dot" />
              </div>
            );
          })}
        </div>
      </section>

      <section className="split-strip">
        <div className="split-card">
          <span className="split-card__num">01</span>
          <span className="split-card__icon">
            <Smartphone size={18} />
          </span>
          <h3>Screen</h3>
          <p>
            The app interface, touch input, canvas and files. It decodes and displays the result.
            The interface never has to crunch.
          </p>
        </div>
        <div className="split-card">
          <span className="split-card__num">02</span>
          <span className="split-card__icon split-card__icon--blue">
            <Waypoints size={18} />
          </span>
          <h3>Hub</h3>
          <p>
            Presence, room codes, least-busy scheduling and binary relay. One small Node process
            runs on any computer in the room.
          </p>
        </div>
        <div className="split-card">
          <span className="split-card__num">03</span>
          <span className="split-card__icon split-card__icon--orange">
            <Cpu size={18} />
          </span>
          <h3>Host</h3>
          <p>
            The agent registers real hardware and kernels, then runs each job in a fresh worker
            thread and streams progress back.
          </p>
        </div>
      </section>
    </div>
  );
}
