import {
  ArrowRight,
  Clock3,
  Cpu,
  Database,
  Image as ImageIcon,
  ListTree,
  Sigma,
  Timer,
  Zap,
} from "lucide-react";
import type { JobStatus, JobSummary } from "../../src/protocol";
import { useAtlas } from "../lib/atlas-context";
import { formatBytes, formatClock, formatMs } from "../lib/format";
import { EventList } from "./EventList";

const STATUS_LABELS: Record<JobStatus, string> = {
  queued: "Queued",
  assigned: "Handed off",
  running: "Running",
  done: "Done",
  error: "Failed",
  cancelled: "Cancelled",
  unassigned: "Local fallback",
};

function JobRow({ job }: { job: JobSummary }) {
  const isImage = job.appId === "pixel-lab";
  const bytes = (job.bytesIn ?? 0) + (job.bytesOut ?? 0);
  return (
    <li className="job-row">
      <span className={`job-row__icon job-row__icon--${isImage ? "image" : "compute"}`}>
        {isImage ? <ImageIcon size={17} /> : <Sigma size={17} />}
      </span>
      <div className="job-row__body">
        <div className="job-row__top">
          <div className="job-row__name">
            <strong>{isImage ? "Pixel Lab" : "Prime Sprint"}</strong>
            <span className={`job-pill job-pill--${job.status}`}>{STATUS_LABELS[job.status]}</span>
          </div>
          <time className="job-row__time">{formatClock(job.createdAt)}</time>
        </div>
        <div className="job-row__route">
          <span>{job.clientName}</span>
          <ArrowRight size={12} />
          <span>{job.hostName ?? "This device"}</span>
          <span className="job-row__action">{job.action}</span>
        </div>
        {job.status === "done" ? (
          <div className="job-row__meta">
            <span>
              <Timer size={12} /> {formatMs(job.computeMs)} compute
            </span>
            <span>
              <Clock3 size={12} /> {formatMs(job.durationMs)} total
            </span>
            <span>
              <Database size={12} /> {bytes > 0 ? formatBytes(bytes) : "no bulk data"}
            </span>
          </div>
        ) : job.error ? (
          <p className="job-row__error">{job.error}</p>
        ) : job.status === "running" || job.status === "assigned" || job.status === "queued" ? (
          <div className="job-row__live">
            <span style={{ width: `${Math.round((job.progress ?? 0) * 100)}%` }} />
            <em>{Math.round((job.progress ?? 0) * 100)}%</em>
          </div>
        ) : null}
      </div>
    </li>
  );
}

export function ActivityView() {
  const { state, staticPreview } = useAtlas();
  const snapshot = state.snapshot;
  if (!snapshot) return null;

  const { jobs, events, hosts } = snapshot;
  const done = jobs.filter((job) => job.status === "done");
  const failed = jobs.filter((job) => job.status === "error" && job.error !== "No computer is online for this app.");
  const cancelled = jobs.filter((job) => job.status === "cancelled");
  const finished = done.length + failed.length + cancelled.length;
  const successRate = finished > 0 ? Math.round((done.length / finished) * 100) : null;
  const totalBytes = done.reduce((sum, job) => sum + (job.bytesIn ?? 0) + (job.bytesOut ?? 0), 0);
  const totalCompute = done.reduce((sum, job) => sum + (job.computeMs ?? 0), 0);

  return (
    <div className="page page--activity">
      <header className="page-head">
        <span className="eyebrow">Activity</span>
        <h1 className="page-head__title">
          Every handoff, <span className="serif-accent">on the record.</span>
        </h1>
        <p className="page-head__lead">
          Jobs, joins and results from this workspace session. Timings separate the compute on the
          host from the trip across the link.
        </p>
      </header>

      <section className="stat-strip" aria-label="Activity summary">
        <div className="stat">
          <span className="stat__icon">
            <Zap size={16} />
          </span>
          <div className="stat__body">
            <strong>
              {done.length}
              <small>jobs</small>
            </strong>
            <span className="stat__label">Finished on a host</span>
            <span className="stat__sub">
              {failed.length} failed · {cancelled.length} cancelled
            </span>
          </div>
        </div>
        <div className="stat">
          <span className="stat__icon">
            <ListTree size={16} />
          </span>
          <div className="stat__body">
            <strong>
              {successRate !== null ? `${successRate}%` : "—"}
            </strong>
            <span className="stat__label">Success rate</span>
            <span className="stat__sub">of finished jobs</span>
          </div>
        </div>
        <div className="stat">
          <span className="stat__icon">
            <Database size={16} />
          </span>
          <div className="stat__body">
            <strong>{totalBytes > 0 ? formatBytes(totalBytes).replace(" ", "") : "—"}</strong>
            <span className="stat__label">Data moved</span>
            <span className="stat__sub">pixels sent + returned</span>
          </div>
        </div>
        <div className="stat">
          <span className="stat__icon">
            <Cpu size={16} />
          </span>
          <div className="stat__body">
            <strong>{totalCompute > 0 ? formatMs(totalCompute) : "—"}</strong>
            <span className="stat__label">Compute time</span>
            <span className="stat__sub">{hosts.length} {hosts.length === 1 ? "host" : "hosts"} in the room</span>
          </div>
        </div>
      </section>

      <div className="activity-layout">
        <section className="panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">Live log</span>
              <h2>Room timeline</h2>
            </div>
            <span className="pill pill--muted">{events.length} events</span>
          </div>
          <EventList events={events} />
        </section>

        <section className="panel">
          <div className="panel__head">
            <div>
              <span className="eyebrow">Job ledger</span>
              <h2>Recent jobs</h2>
            </div>
            <span className="pill pill--muted">{jobs.length} shown</span>
          </div>
          {jobs.length > 0 ? (
            <ul className="job-list">
              {jobs.map((job) => (
                <JobRow key={job.id} job={job} />
              ))}
            </ul>
          ) : (
            <p className="empty-note">
              {staticPreview
                ? "No hub activity. This static preview runs apps on this device, so jobs are not logged here."
                : "No jobs yet. Open Pixel Lab or Prime Sprint and the handoffs will appear here."}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
