import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Check,
  CircleAlert,
  Cpu,
  LoaderCircle,
  Play,
  RefreshCw,
  Square,
  Timer,
  Trophy,
  Zap,
} from "lucide-react";
import type { HostView } from "../../src/protocol";
import { AtlasError, type AtlasRunResult } from "../../src/sdk";
import { useAtlas } from "../lib/atlas-context";
import { formatCount, formatMs } from "../lib/format";
import { isPrime, numberSequence } from "../lib/primes";
import type { Route } from "../lib/router";
import { AppHeader } from "./AppHeader";
import { ScreenIcon } from "./Sidebar";

interface ComputeLabProps {
  hosts: HostView[];
  navigate: (route: Route) => void;
}

type SprintMode = "race" | "host" | "local";
type RunStatus = "idle" | "queued" | "running" | "done" | "error";

interface RunnerState {
  status: RunStatus;
  progress: number;
  note?: string;
  hostName?: string;
  result?: AtlasRunResult;
  error?: string;
}

interface PrimeOutput {
  count: number;
  limit: number;
  lastPrime: number;
}

const LIMIT_PRESETS = [
  { value: 5_000_000, label: "5 million" },
  { value: 15_000_000, label: "15 million" },
  { value: 30_000_000, label: "30 million" },
  { value: 50_000_000, label: "50 million" },
];

const IDLE: RunnerState = { status: "idle", progress: 0 };

function primeOutput(result?: AtlasRunResult): PrimeOutput | null {
  if (!result) return null;
  const output = result.output;
  if (typeof output.count !== "number" || typeof output.limit !== "number") return null;
  return {
    count: output.count,
    limit: output.limit,
    lastPrime: typeof output.lastPrime === "number" ? output.lastPrime : 0,
  };
}

function statusLabel(state: RunnerState, offline = false): string {
  switch (state.status) {
    case "queued":
      return "Queued";
    case "running":
      return "Counting";
    case "done":
      return "Finished";
    case "error":
      return "Failed";
    default:
      return offline ? "Offline" : "Ready";
  }
}

function RunnerCard({
  tone,
  icon,
  title,
  subtitle,
  state,
  offline = false,
  isWinner = false,
}: {
  tone: "host" | "local";
  icon: ReactNode;
  title: string;
  subtitle: string;
  state: RunnerState;
  offline?: boolean;
  isWinner?: boolean;
}) {
  const output = primeOutput(state.result);
  const percent = Math.round(Math.min(1, Math.max(0, state.progress)) * 100);
  return (
    <article className={`runner-card runner-card--${tone}${isWinner ? " runner-card--winner" : ""}`}>
      <div className="runner-card__head">
        <span className={`runner-card__icon runner-card__icon--${tone}`}>{icon}</span>
        <div className="runner-card__title">
          <strong>{title}</strong>
          <span>{subtitle}</span>
        </div>
        <span className={`runner-status runner-status--${state.status}${offline ? " runner-status--offline" : ""}`}>
          {state.status === "running" || state.status === "queued" ? (
            <LoaderCircle size={11} className="spin" />
          ) : state.status === "done" ? (
            <Check size={11} />
          ) : null}
          {statusLabel(state, offline)}
        </span>
        {isWinner ? (
          <span className="runner-crown" title="Fastest to the result">
            <Trophy size={13} />
          </span>
        ) : null}
      </div>

      {state.status === "done" && state.result ? (
        <>
          <div className="runner-card__time">
            <strong>{formatMs(state.result.totalMs)}</strong>
            <span>to result</span>
          </div>
          <div className="runner-card__details">
            <span>
              Compute <strong>{formatMs(state.result.computeMs)}</strong>
            </span>
            <span>
              Handoff <strong>{formatMs(state.result.transportMs)}</strong>
            </span>
          </div>
          <div className="runner-card__foot">
            {output ? `${formatCount(output.count)} primes` : state.result.summary}
            {typeof state.result.metrics.throughputPerSec === "number"
              ? ` · ${formatCount(state.result.metrics.throughputPerSec)}/s`
              : ""}
          </div>
        </>
      ) : state.status === "error" ? (
        <div className="runner-card__error">
          <CircleAlert size={15} />
          <span>{state.error ?? "The runner could not finish."}</span>
        </div>
      ) : state.status === "running" || state.status === "queued" ? (
        <>
          <div className="runner-card__progress">
            <span style={{ width: `${percent}%` }} />
          </div>
          <div className="runner-card__running">
            <span>{state.note ?? "Working…"}</span>
            <strong>{percent}%</strong>
          </div>
        </>
      ) : (
        <div className="runner-card__idle">
          {offline
            ? "No computer is online. Start the agent to add a host."
            : "Not in this sprint yet. Press start to run it."}
        </div>
      )}
    </article>
  );
}

export function ComputeLab({ hosts, navigate }: ComputeLabProps) {
  const { primeLab, state: atlasState, clientKind } = useAtlas();
  const [limit, setLimit] = useState(15_000_000);
  const [mode, setMode] = useState<SprintMode>("race");
  const [running, setRunning] = useState(false);
  const [hostRun, setHostRun] = useState<RunnerState>(IDLE);
  const [localRun, setLocalRun] = useState<RunnerState>(IDLE);
  const [elapsedMs, setElapsedMs] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const startedAtRef = useRef(0);
  const autoStartedRef = useRef(false);
  const mountedRef = useRef(true);

  const activeHost = hosts[0];
  const ready = Boolean(atlasState.snapshot);

  const runSprint = useCallback(async () => {
    if (running) return;
    if (mode === "host" && !activeHost) {
      setHostRun({
        status: "error",
        progress: 0,
        error: "No compute host is online. Start the agent or choose Race / This device.",
      });
      setLocalRun(IDLE);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    const runHost = mode !== "local" && Boolean(activeHost);
    const runLocal = mode !== "host";

    startedAtRef.current = performance.now();
    setElapsedMs(0);
    setRunning(true);
    setHostRun(
      runHost
        ? { status: "queued", progress: 0, note: "Waiting for a host", hostName: activeHost?.name }
        : IDLE,
    );
    setLocalRun(runLocal ? { status: "queued", progress: 0, note: "Starting local worker" } : IDLE);

    const tasks: Array<Promise<void>> = [];

    if (runHost) {
      tasks.push(
        (async () => {
          try {
            const res = await primeLab.run("count", {
              payload: { limit },
              prefer: "host",
              signal: controller.signal,
              onAssigned: (info) => {
                if (seq !== seqRef.current) return;
                setHostRun({
                  status: "running",
                  progress: 0.02,
                  hostName: info.hostName,
                  note: `${info.hostName} is sieving`,
                });
              },
              onProgress: (value, note) => {
                if (seq !== seqRef.current) return;
                setHostRun((prev) => ({
                  ...prev,
                  status: "running",
                  progress: Math.max(0.02, value),
                  note: note ?? "Sieving",
                }));
              },
            });
            if (seq !== seqRef.current || !mountedRef.current) return;
            setHostRun({
              status: "done",
              progress: 1,
              result: res,
              hostName: res.host?.name ?? activeHost?.name,
            });
          } catch (err) {
            if (controller.signal.aborted || (err instanceof AtlasError && err.code === "CANCELLED")) return;
            if (seq !== seqRef.current || !mountedRef.current) return;
            setHostRun((prev) => ({
              ...prev,
              status: "error",
              progress: 0,
              error: err instanceof Error ? err.message : "The host could not finish.",
            }));
          }
        })(),
      );
    }

    if (runLocal) {
      tasks.push(
        (async () => {
          try {
            const res = await primeLab.run("count", {
              payload: { limit },
              prefer: "local",
              signal: controller.signal,
              onProgress: (value, note) => {
                if (seq !== seqRef.current) return;
                setLocalRun({
                  status: "running",
                  progress: Math.max(0.02, value),
                  note: note ?? "Sieving",
                });
              },
            });
            if (seq !== seqRef.current || !mountedRef.current) return;
            setLocalRun({ status: "done", progress: 1, result: res });
          } catch (err) {
            if (controller.signal.aborted || (err instanceof AtlasError && err.code === "CANCELLED")) return;
            if (seq !== seqRef.current || !mountedRef.current) return;
            setLocalRun({
              status: "error",
              progress: 0,
              error: err instanceof Error ? err.message : "This device could not finish.",
            });
          }
        })(),
      );
    }

    await Promise.allSettled(tasks);
    if (seq === seqRef.current && mountedRef.current) setRunning(false);
  }, [running, mode, activeHost, primeLab, limit]);

  const runSprintRef = useRef(runSprint);
  runSprintRef.current = runSprint;

  // Run one race by itself when the app opens so the room has something to show.
  useEffect(() => {
    mountedRef.current = true;
    if (!ready || autoStartedRef.current) return;
    autoStartedRef.current = true;
    const timer = setTimeout(() => {
      void runSprintRef.current();
    }, 700);
    return () => clearTimeout(timer);
  }, [ready]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      seqRef.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setElapsedMs(performance.now() - startedAtRef.current);
    }, 73);
    return () => clearInterval(timer);
  }, [running]);

  const cancelSprint = () => {
    abortRef.current?.abort();
    seqRef.current += 1;
    setRunning(false);
    setHostRun((prev) =>
      prev.status === "done" || prev.status === "error" ? prev : IDLE,
    );
    setLocalRun((prev) =>
      prev.status === "done" || prev.status === "error" ? prev : IDLE,
    );
  };

  const chooseLimit = (value: number) => {
    if (running || value === limit) return;
    setLimit(value);
    setHostRun(IDLE);
    setLocalRun(IDLE);
    setElapsedMs(0);
  };

  const hostOut = primeOutput(hostRun.result);
  const localOut = primeOutput(localRun.result);
  const display = hostOut ?? localOut;
  const displayLimit = display?.limit ?? limit;

  const bothDone = hostRun.status === "done" && localRun.status === "done" && hostRun.result && localRun.result;
  const hostTime = hostRun.result?.totalMs ?? 0;
  const localTime = localRun.result?.totalMs ?? 0;
  const hostCompute = hostRun.result?.computeMs ?? 0;
  const localCompute = localRun.result?.computeMs ?? 0;
  const hostWins = bothDone ? hostTime <= localTime : false;
  const speedup = bothDone ? Math.max(hostTime, localTime) / Math.max(0.001, Math.min(hostTime, localTime)) : 1;
  const countsMatch = Boolean(bothDone && hostOut && localOut && hostOut.count === localOut.count);

  const activeRunners = [hostRun, localRun].filter((runner) => runner.status !== "idle");
  const combinedProgress =
    activeRunners.length > 0
      ? activeRunners.reduce((sum, runner) => sum + runner.progress, 0) / activeRunners.length
      : 0;
  const progressPercent =
    !running && display ? 100 : Math.round(Math.min(1, Math.max(0, combinedProgress)) * 100);
  const liveNote = running
    ? hostRun.status === "running" || hostRun.status === "queued"
      ? (hostRun.note ?? "Host is working")
      : (localRun.note ?? "Local worker is working")
    : hostRun.status === "done" || localRun.status === "done"
      ? "Sprint complete"
      : "Ready when you are";

  const localTitle = clientKind === "phone" ? "This phone" : clientKind === "tablet" ? "This tablet" : "This browser";
  const hostTitle = hostRun.hostName ?? activeHost?.name ?? "Compute host";

  const modeCopy =
    mode === "race"
      ? "Both runners start together. The count appears as soon as the host answers."
      : mode === "host"
        ? "Only your computer counts. The screen stays here and shows the result."
        : "Only this device counts. A good baseline for the comparison.";

  return (
    <div className="page page--app">
      <AppHeader
        appId="compute-lab"
        action="compute.primes"
        subtitle="A prime-count race between your computer and this device."
        hosts={hosts}
        navigate={navigate}
      />

      <div className="prime-layout">
        <section className="prime-hero">
          <div className="prime-hero__glow" aria-hidden="true" />
          <div className="prime-hero__top">
            <span className="prime-hero__overline">
              <Zap size={13} /> Prime count · integers up to {formatCount(displayLimit)}
            </span>
            <span className={`prime-hero__state${running ? " prime-hero__state--live" : ""}`}>
              {running ? <LoaderCircle size={13} className="spin" /> : <Timer size={13} />}
              {running ? `${(elapsedMs / 1000).toFixed(2)} s` : bothDone ? "Race complete" : "Kernel sprint"}
            </span>
          </div>

          <div className="prime-hero__number-wrap">
            <span className="eyebrow">Primes found</span>
            <div className="prime-hero__number" aria-live="polite">
              {display ? formatCount(display.count) : running ? "…" : "—"}
            </div>
            <p className="prime-hero__caption">
              {display
                ? `Last prime ${formatCount(display.lastPrime)} · every prime up to ${formatCount(display.limit)}`
                : running
                  ? "Sieving multiples and counting what is left."
                  : "Choose a limit and start the sprint."}
            </p>
          </div>

          <div className="prime-hero__progress">
            <div className="prime-hero__track">
              <span
                className={`prime-hero__fill${running ? " prime-hero__fill--live" : ""}`}
                style={{ width: `${running || display ? progressPercent : 0}%` }}
              />
            </div>
            <div className="prime-hero__progress-meta">
              <span>{liveNote}</span>
              <strong>{running || display ? `${progressPercent}%` : "0%"}</strong>
            </div>
          </div>

          <div className="prime-hero__actions">
            <button
              type="button"
              className="btn btn--primary btn--lg"
              disabled={running}
              onClick={() => void runSprint()}
            >
              {running ? (
                <>
                  <LoaderCircle size={17} className="spin" /> Sprint in progress…
                </>
              ) : hostRun.status === "done" || localRun.status === "done" ? (
                <>
                  <RefreshCw size={16} /> Run sprint again
                </>
              ) : (
                <>
                  <Play size={17} /> Start sprint
                </>
              )}
            </button>
            {running ? (
              <button type="button" className="btn btn--ghost btn--lg" onClick={cancelSprint}>
                <Square size={13} /> Cancel
              </button>
            ) : null}
          </div>

          <div className="prime-field-card">
            <div className="prime-field-card__head">
              <span>First 72 integers</span>
              <span>
                <i className="prime-legend" /> prime
              </span>
            </div>
            <div className="prime-field prime-field--large" aria-hidden="true">
              {numberSequence(2, 72).map((value) => (
                <span key={value} className={isPrime(value) ? "is-prime" : ""}>
                  {value}
                </span>
              ))}
            </div>
          </div>
        </section>

        <aside className="prime-side">
          <div className="prime-panel">
            <div className="prime-panel__block">
              <div className="control-head">
                <span className="control-head__label">Count up to</span>
                <span className="control-head__value">{formatCount(limit)}</span>
              </div>
              <div className="chip-row" role="group" aria-label="Prime limit">
                {LIMIT_PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    className={`chip${limit === preset.value ? " chip--active" : ""}`}
                    aria-pressed={limit === preset.value}
                    disabled={running}
                    onClick={() => chooseLimit(preset.value)}
                  >
                    {formatCount(preset.value)}
                  </button>
                ))}
              </div>
            </div>

            <div className="prime-panel__block">
              <div className="control-head">
                <span className="control-head__label">Who runs it</span>
              </div>
              <div className="mode-grid" role="group" aria-label="Sprint mode">
                <button
                  type="button"
                  className={`mode-btn${mode === "race" ? " mode-btn--active" : ""}`}
                  aria-pressed={mode === "race"}
                  disabled={running}
                  onClick={() => setMode("race")}
                >
                  <Zap size={15} />
                  <span>Race</span>
                </button>
                <button
                  type="button"
                  className={`mode-btn${mode === "host" ? " mode-btn--active" : ""}`}
                  aria-pressed={mode === "host"}
                  disabled={running || !activeHost}
                  title={activeHost ? "Run only on the host" : "No host online"}
                  onClick={() => setMode("host")}
                >
                  <Cpu size={15} />
                  <span>Host only</span>
                </button>
                <button
                  type="button"
                  className={`mode-btn${mode === "local" ? " mode-btn--active" : ""}`}
                  aria-pressed={mode === "local"}
                  disabled={running}
                  onClick={() => setMode("local")}
                >
                  <ScreenIcon kind={clientKind} size={15} />
                  <span>This device</span>
                </button>
              </div>
              <p className="mode-copy">{modeCopy}</p>
            </div>
          </div>

          <div className="race-stack">
            <RunnerCard
              tone="host"
              icon={<Cpu size={18} />}
              title={hostTitle}
              subtitle={activeHost ? `Host · ${activeHost.threads} threads · local link` : "Host · none online"}
              state={hostRun}
              offline={!activeHost && hostRun.status === "idle"}
              isWinner={Boolean(bothDone && hostWins)}
            />
            <RunnerCard
              tone="local"
              icon={<ScreenIcon kind={clientKind} size={18} />}
              title={localTitle}
              subtitle="On-device worker · same kernel"
              state={localRun}
              isWinner={Boolean(bothDone && !hostWins)}
            />
          </div>

          <div className={`verdict${bothDone ? " verdict--done" : ""}`}>
            <span className="verdict__icon">
              {bothDone ? <Trophy size={17} /> : <Zap size={17} />}
            </span>
            <div>
              {bothDone ? (
                <>
                  <strong>
                    {speedup < 1.05
                      ? `Photo finish — ${hostWins ? hostTitle : localTitle} gets there first.`
                      : `${hostWins ? hostTitle : localTitle} gets to the result ${speedup.toFixed(2)}× sooner.`}
                  </strong>
                  <span>
                    {countsMatch
                      ? `Both runners agree: ${formatCount(hostOut?.count ?? 0)} primes, same result.`
                      : "The two runners returned different counts. Check the host agent."}{" "}
                    Times run from start to finished result; pure compute and handoff are on each card.
                  </span>
                </>
              ) : hostRun.status === "error" && localRun.status === "done" ? (
                <>
                  <strong>This device finished on its own.</strong>
                  <span>{hostRun.error} No host comparison is available for this sprint.</span>
                </>
              ) : hostRun.status === "done" && localRun.status !== "done" ? (
                <>
                  <strong>Host sprint complete.</strong>
                  <span>
                    {formatCount(hostOut?.count ?? 0)} primes, ready in {formatMs(hostTime)} ({formatMs(hostCompute)} compute).
                    {mode === "race"
                      ? localRun.status === "error"
                        ? " This device could not finish its half of the race."
                        : " Waiting on the rest of the race."
                      : " Switch to Race to compare this device."}
                  </span>
                </>
              ) : localRun.status === "done" && hostRun.status !== "done" ? (
                <>
                  <strong>Local sprint complete.</strong>
                  <span>
                    {formatCount(localOut?.count ?? 0)} primes, ready in {formatMs(localTime)} ({formatMs(localCompute)} compute).
                    {mode === "race" || hostRun.status === "error"
                      ? " No host result is available to compare."
                      : " No host is online, so this device ran alone."}
                  </span>
                </>
              ) : running ? (
                <>
                  <strong>Both cards update live.</strong>
                  <span>The big number appears as soon as the first runner returns.</span>
                </>
              ) : (
                <>
                  <strong>One kernel, two places.</strong>
                  <span>
                    Prime Sprint uses the same algorithm on both sides, so the counts should always
                    match.
                  </span>
                </>
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
