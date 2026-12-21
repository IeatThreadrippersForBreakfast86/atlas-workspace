import { execFileSync } from "node:child_process";
import os from "node:os";
import WebSocket, { type RawData } from "ws";
import {
  APP_IDS,
  ATLAS_VERSION,
  KERNEL_ACTIONS,
  LIMITS,
  PROTOCOL_VERSION,
  actionMatchesApp,
  decodeBinaryFrame,
  encodeBinaryFrame,
  formatBytes,
  isAppId,
  isKernelAction,
  isRecord,
  type AgentToHubMessage,
  type HostLoad,
  type HostSpecs,
  type HubToAgentMessage,
  type JobRunMessage,
} from "../protocol";
import { JobRunner } from "./runner";

interface AgentOptions {
  hub: string;
  room: string;
  name: string;
  gpu?: string;
  maxJobs?: number;
  help: boolean;
}

function parseArgs(argv: string[]): AgentOptions {
  const hostname = os.hostname().replace(/\.local$/i, "") || "Computer";
  const options: AgentOptions = {
    hub: process.env.ATLAS_HUB ?? "http://localhost:3000",
    room: (process.env.ATLAS_ROOM ?? "").toUpperCase(),
    name: process.env.ATLAS_HOST_NAME ?? hostname,
    gpu: process.env.ATLAS_GPU,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--hub" || arg === "-H" || arg === "--url") options.hub = next() ?? options.hub;
    else if (arg === "--room" || arg === "-r") options.room = (next() ?? "").toUpperCase();
    else if (arg === "--name" || arg === "-n") options.name = next() ?? options.name;
    else if (arg === "--gpu") options.gpu = next();
    else if (arg === "--max-jobs" || arg === "-j") options.maxJobs = Number(next());
    else if (arg === "--help" || arg === "-h") options.help = true;
  }
  options.room = options.room.replace(/[^A-Z0-9]/g, "").slice(0, 12);
  options.name = options.name.trim().slice(0, 48) || "Computer";
  if (options.maxJobs !== undefined && (!Number.isFinite(options.maxJobs) || options.maxJobs < 1)) {
    options.maxJobs = undefined;
  }
  return options;
}

function printHelp(): void {
  console.log(`Atlas agent v${ATLAS_VERSION}

Turns this computer into a compute host for an Atlas workspace.

Usage:
  npm run agent -- [options]

Options:
  -H, --hub <url>       Atlas hub URL (default: http://localhost:3000)
  -r, --room <code>     Workspace invite code (default: hub's home room)
  -n, --name <name>     Name shown in the workspace (default: hostname)
      --gpu <label>     GPU name to show (default: try to detect)
  -j, --max-jobs <n>    Maximum jobs to run at once (default: auto)
  -h, --help            Show this help

Environment:
  ATLAS_HUB, ATLAS_ROOM, ATLAS_HOST_NAME, ATLAS_GPU
`);
}

function toWebSocketUrl(hub: string): string {
  let url: URL;
  try {
    url = new URL(hub);
  } catch {
    throw new Error(`Hub URL is not valid: ${hub}`);
  }
  if (url.protocol === "http:") url.protocol = "ws:";
  else if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error("Hub URL must start with http://, https://, ws:// or wss://.");
  }
  if (!url.pathname.endsWith("/ws")) {
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/ws`;
  }
  return url.toString();
}

function detectGpu(platform: string): string | undefined {
  try {
    if (platform === "linux") {
      const output = execFileSync("lspci", [], {
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const line = output
        .split("\n")
        .find((entry) => /\b(vga|3d|display)\b/i.test(entry));
      if (!line) return undefined;
      const match = line.match(/:\s*([^:]+)$/);
      return match?.[1]?.trim().slice(0, 64) || undefined;
    }
    if (platform === "darwin") {
      const output = execFileSync("system_profiler", ["SPDisplaysDataType"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const match = output.match(/Chipset Model:\s*(.+)/);
      return match?.[1]?.trim().slice(0, 64) || undefined;
    }
    if (platform === "win32") {
      const output = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "(Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name)",
        ],
        { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] },
      );
      return output.trim().slice(0, 64) || undefined;
    }
  } catch {
    // GPU reporting is best-effort. The agent works without it.
  }
  return undefined;
}

function collectSpecs(options: AgentOptions): HostSpecs {
  const cpus = os.cpus();
  const threads = typeof os.availableParallelism === "function" ? os.availableParallelism() : cpus.length || 1;
  const cpuModel = cpus[0]?.model?.trim().replace(/\s+/g, " ") || "Unknown CPU";
  const platform = os.platform();
  const gpu = options.gpu?.trim() || detectGpu(platform);
  const maxJobs = Math.max(
    1,
    Math.min(8, Math.round(options.maxJobs ?? Math.max(1, Math.min(3, Math.floor(threads / 2))))),
  );
  return {
    name: options.name,
    platform,
    arch: os.arch(),
    cpuModel,
    cores: cpus.length > 0 ? cpus.length : threads,
    threads,
    memoryBytes: os.totalmem(),
    ...(gpu ? { gpu } : {}),
    runtime: "Node.js",
    nodeVersion: process.version,
    maxJobs,
  };
}

interface CpuSnapshot {
  idle: number;
  total: number;
}

function readCpuTimes(): CpuSnapshot {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function main(): void {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  let wsUrl: string;
  try {
    wsUrl = toWebSocketUrl(options.hub);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }

  const specs = collectSpecs(options);
  const runner = new JobRunner();
  const pendingBinary = new Map<string, JobRunMessage>();
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectDelay = 1000;
  let hostId: string | null = null;
  let shuttingDown = false;
  let fatalClose = false;
  let lastCpu = readCpuTimes();

  const sampleCpu = (): number => {
    const now = readCpuTimes();
    const idleDelta = now.idle - lastCpu.idle;
    const totalDelta = now.total - lastCpu.total;
    lastCpu = now;
    if (totalDelta <= 0) return 0;
    return Math.min(100, Math.max(0, (1 - idleDelta / totalDelta) * 100));
  };

  const send = (message: AgentToHubMessage): void => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The close handler reconnects.
    }
  };

  const activeJobs = (): number => runner.activeCount + pendingBinary.size;

  const readLoad = (): HostLoad => ({
    activeJobs: activeJobs(),
    cpuPercent: Math.round(sampleCpu() * 10) / 10,
    freeMemoryBytes: os.freemem(),
  });

  const startHeartbeat = (): void => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (hostId) send({ type: "agent.heartbeat", load: readLoad() });
    }, LIMITS.agentHeartbeatMs);
    heartbeatTimer.unref?.();
  };

  const startJob = (job: JobRunMessage, binary?: Uint8Array): void => {
    const started = runner.run(
      {
        jobId: job.jobId,
        action: job.action,
        payload: job.payload,
        binary,
        timeoutMs: job.timeoutMs,
      },
      {
        onProgress: (progress, note) => {
          send({
            type: "job.progress",
            jobId: job.jobId,
            progress,
            ...(note ? { note } : {}),
          });
        },
        onResult: (result) => {
          const hasBinary = Boolean(result.binary);
          const payload = {
            summary: result.summary,
            metrics: result.metrics,
            output: result.output,
            hasBinary,
            ...(result.binary ? { binaryBytes: result.binary.byteLength } : {}),
          };
          send({ type: "job.result", jobId: job.jobId, result: payload });
          if (result.binary && ws && ws.readyState === WebSocket.OPEN) {
            const frame = encodeBinaryFrame({ jobId: job.jobId, purpose: "output" }, result.binary);
            ws.send(frame, { binary: true });
          }
          console.log(
            `  ✓ ${job.action} ${job.jobId} done · ${Math.round(result.metrics.computeMs)} ms compute`,
          );
        },
        onError: (code, message) => {
          send({ type: "job.error", jobId: job.jobId, code, message });
          console.warn(`  ! ${job.action} ${job.jobId} failed (${code}): ${message}`);
        },
      },
    );
    if (!started) {
      send({
        type: "job.error",
        jobId: job.jobId,
        code: "BUSY",
        message: `${specs.name} is already running the maximum number of jobs.`,
      });
    }
  };

  const handleJobRun = (msg: Record<string, unknown>): void => {
    const jobId = msg.jobId;
    const appId = msg.appId;
    const action = msg.action;
    if (
      typeof jobId !== "string" ||
      !isAppId(appId) ||
      !isKernelAction(action) ||
      !actionMatchesApp(appId, action) ||
      !isRecord(msg.payload)
    ) {
      send({
        type: "job.error",
        jobId: typeof jobId === "string" ? jobId : "unknown",
        code: "BAD_JOB",
        message: "The hub sent an invalid job.",
      });
      return;
    }
    const hasBinary = msg.hasBinary === true;
    const binaryBytes = typeof msg.binaryBytes === "number" ? msg.binaryBytes : 0;
    if (hasBinary && (!Number.isInteger(binaryBytes) || binaryBytes <= 0 || binaryBytes > 48 * 1024 * 1024)) {
      send({ type: "job.error", jobId, code: "BAD_JOB", message: "Invalid binary size." });
      return;
    }
    const timeoutMs = typeof msg.timeoutMs === "number" ? msg.timeoutMs : 60_000;
    const job: JobRunMessage = {
      type: "job.run",
      jobId,
      appId,
      action,
      payload: msg.payload,
      hasBinary,
      ...(hasBinary ? { binaryBytes } : {}),
      timeoutMs,
    };
    send({ type: "job.accepted", jobId });
    if (hasBinary) {
      pendingBinary.set(jobId, job);
      return;
    }
    startJob(job);
  };

  const handleBinary = (data: RawData): void => {
    let frame: ReturnType<typeof decodeBinaryFrame>;
    try {
      frame = decodeBinaryFrame(toBuffer(data));
    } catch (error) {
      console.warn(`  ! Bad binary frame from hub: ${error instanceof Error ? error.message : error}`);
      return;
    }
    if (frame.header.purpose !== "input") return;
    const job = pendingBinary.get(frame.header.jobId);
    if (!job) return;
    pendingBinary.delete(job.jobId);
    if (frame.body.byteLength !== job.binaryBytes) {
      send({
        type: "job.error",
        jobId: job.jobId,
        code: "BAD_FRAME",
        message: "The input data size does not match the job.",
      });
      return;
    }
    startJob(job, new Uint8Array(frame.body));
  };

  const handleMessage = (msg: Record<string, unknown>): void => {
    switch (msg.type) {
      case "agent.welcome": {
        hostId = typeof msg.hostId === "string" ? msg.hostId : null;
        reconnectDelay = 1000;
        startHeartbeat();
        console.log("");
        console.log(`Atlas agent v${ATLAS_VERSION}  ·  ${specs.name}`);
        console.log(`  Hub:    ${wsUrl}`);
        console.log(`  Host:   ${hostId ?? "connected"}`);
        console.log(`  CPU:    ${specs.cpuModel} (${specs.threads} threads)`);
        console.log(`  Memory: ${formatBytes(specs.memoryBytes)} · GPU: ${specs.gpu ?? "not reported"}`);
        console.log(`  Slots:  up to ${specs.maxJobs} jobs at once`);
        console.log("  Waiting for work. Press Ctrl+C to stop.");
        console.log("");
        return;
      }
      case "ping": {
        if (typeof msg.t === "number") send({ type: "pong", t: msg.t });
        return;
      }
      case "job.run":
        handleJobRun(msg);
        return;
      case "job.cancel": {
        if (typeof msg.jobId !== "string") return;
        pendingBinary.delete(msg.jobId);
        if (runner.cancel(msg.jobId)) {
          console.log(`  × job ${msg.jobId} cancelled`);
        }
        return;
      }
      case "error": {
        const code = typeof msg.code === "string" ? msg.code : "HUB_ERROR";
        const message = typeof msg.message === "string" ? msg.message : "The hub reported an error.";
        console.error(`Hub error (${code}): ${message}`);
        if (code === "ROOM_NOT_FOUND" || code === "PROTOCOL_MISMATCH" || code === "ROOM_FULL") {
          fatalClose = true;
        }
        return;
      }
      default:
        return;
    }
  };

  const scheduleReconnect = (): void => {
    if (shuttingDown || fatalClose) return;
    if (reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(10_000, reconnectDelay * 2);
    console.warn(`Hub connection lost. Retrying in ${(delay / 1000).toFixed(0)}s…`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const connect = (): void => {
    if (shuttingDown) return;
    hostId = null;
    pendingBinary.clear();
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;

    const socket = new WebSocket(wsUrl, { maxPayload: 56 * 1024 * 1024, perMessageDeflate: false });
    ws = socket;

    socket.on("open", () => {
      reconnectDelay = 1000;
      socket.send(
        JSON.stringify({
          type: "agent.hello",
          protocol: PROTOCOL_VERSION,
          ...(options.room ? { room: options.room } : {}),
          specs,
          apps: [...APP_IDS],
          actions: [...KERNEL_ACTIONS],
        } satisfies AgentToHubMessage),
      );
    });

    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        handleBinary(data);
        return;
      }
      try {
        const parsed = JSON.parse(toBuffer(data).toString("utf8")) as unknown;
        if (isRecord(parsed)) handleMessage(parsed as HubToAgentMessage & Record<string, unknown>);
      } catch {
        console.warn("  ! Received a message that was not valid JSON.");
      }
    });

    socket.on("error", (error) => {
      if (!fatalClose && !shuttingDown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ECONNREFUSED") {
          console.warn(`Hub is not reachable at ${wsUrl}.`);
        }
      }
    });

    socket.on("close", () => {
      if (ws === socket) ws = null;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = null;
      hostId = null;
      pendingBinary.clear();
      if (fatalClose) {
        console.error("Agent stopped. Check --hub and --room, then start it again.");
        process.exit(1);
      }
      scheduleReconnect();
    });
  };

  const shutdown = (): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    reconnectTimer = null;
    heartbeatTimer = null;
    pendingBinary.clear();
    runner.cancelAll();
    try {
      ws?.close(1000, "Agent shutting down");
    } catch {
      // Ignore a socket that is already closed.
    }
    console.log("\nAtlas agent stopped.");
    setTimeout(() => process.exit(0), 80);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.log(`Connecting ${specs.name} to ${wsUrl}…`);
  connect();
}

main();
