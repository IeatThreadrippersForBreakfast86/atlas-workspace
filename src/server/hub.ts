import type { RawData, WebSocket, WebSocketServer } from "ws";
import {
  ACTION_SPECS,
  ATLAS_APPS,
  LIMITS,
  PROTOCOL_VERSION,
  actionMatchesApp,
  decodeBinaryFrame,
  formatBytes,
  hostSupports,
  isAppId,
  isClientKind,
  isKernelAction,
  isRecord,
  isValidHostSpecs,
  newId,
  shortCode,
  type ActivityEvent,
  type AppId,
  type ClientKind,
  type ClientToHubMessage,
  type ClientView,
  type HostSpecs,
  type HostView,
  type HubToAgentMessage,
  type HubToClientMessage,
  type JobResultPayload,
  type JobStatus,
  type JobSummary,
  type KernelAction,
  type RoomInfo,
  type RoomSnapshot,
} from "../protocol";

interface LoggerLike {
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

export interface AtlasHubOptions {
  roomName?: string;
  roomCode?: string;
  hubVersion: string;
  logger?: LoggerLike | null;
}

interface PendingSocket {
  connectedAt: number;
  timer: ReturnType<typeof setTimeout>;
}

interface ClientRecord {
  view: ClientView;
  ws: WebSocket;
}

interface HostRecord {
  view: HostView;
  ws: WebSocket;
  activeJobIds: Set<string>;
  lastPingSentAt: number;
}

interface JobRecord {
  view: JobSummary;
  payload: Record<string, unknown>;
  preferHostId?: string;
  hasInputBinary: boolean;
  requestedBinaryBytes: number;
  bufferedBinary: Buffer | null;
  binaryForwarded: boolean;
  outputForwarded: boolean;
  timeout: ReturnType<typeof setTimeout> | null;
}

const FINISHED_STATUSES: ReadonlySet<JobStatus> = new Set(["done", "error", "cancelled", "unassigned"]);

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function appName(appId: AppId): string {
  return ATLAS_APPS.find((app) => app.id === appId)?.name ?? appId;
}

function cleanText(value: unknown, maxLength: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, maxLength);
  return clean.length > 0 ? clean : fallback;
}

/**
 * The Atlas hub owns one local room. It tracks browsers and worker hosts,
 * chooses a host for each compute job, forwards binary data without copying
 * where possible, and keeps a live snapshot for the UI.
 */
export class AtlasHub {
  readonly room: RoomInfo;
  private readonly clients = new Map<string, ClientRecord>();
  private readonly hosts = new Map<string, HostRecord>();
  private readonly jobs = new Map<string, JobRecord>();
  private readonly queuedJobs: string[] = [];
  private readonly socketClients = new Map<WebSocket, string>();
  private readonly socketHosts = new Map<WebSocket, HostRecord>();
  private readonly pendingSockets = new Map<WebSocket, PendingSocket>();
  private readonly events: ActivityEvent[] = [];
  private readonly logger: LoggerLike | null;
  private readonly hubVersion: string;
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AtlasHubOptions) {
    this.room = {
      name: options.roomName ?? "Home Atlas",
      code: options.roomCode ?? shortCode(6),
      createdAt: Date.now(),
    };
    this.hubVersion = options.hubVersion;
    this.logger = options.logger ?? null;
    this.pushEvent("system", "info", "Atlas hub started", `Room ${this.room.code}`);
  }

  attach(wss: WebSocketServer): void {
    wss.on("connection", (ws) => this.handleConnection(ws));
    this.maintenanceTimer = setInterval(() => this.maintenance(), 4000);
    this.maintenanceTimer.unref?.();
  }

  close(): void {
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.maintenanceTimer = null;
    this.snapshotTimer = null;
    for (const job of this.jobs.values()) {
      if (job.timeout) clearTimeout(job.timeout);
      job.timeout = null;
    }
    for (const pending of this.pendingSockets.values()) clearTimeout(pending.timer);
    for (const ws of this.pendingSockets.keys()) {
      try {
        ws.terminate();
      } catch {
        // The socket is already gone.
      }
    }
  }

  getInfo(): { name: string; version: string; protocol: number } {
    return { name: "Atlas", version: this.hubVersion, protocol: PROTOCOL_VERSION };
  }

  getSnapshot(): RoomSnapshot {
    const hosts = [...this.hosts.values()]
      .map((host) => this.hostView(host))
      .sort((a, b) => a.connectedAt - b.connectedAt);
    const clients = [...this.clients.values()]
      .map((client) => ({ ...client.view }))
      .sort((a, b) => a.joinedAt - b.joinedAt);
    const jobs = [...this.jobs.values()]
      .map((job) => ({ ...job.view }))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
    return {
      room: { ...this.room },
      hosts,
      clients,
      jobs,
      events: this.events.map((event) => ({ ...event })),
      serverTime: Date.now(),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Socket lifecycle                                                 */
  /* ---------------------------------------------------------------- */

  private handleConnection(ws: WebSocket): void {
    const timer = setTimeout(() => {
      if (!this.pendingSockets.has(ws)) return;
      try {
        ws.close(4000, "Hello timeout");
      } catch {
        // The socket is already gone.
      }
      const killer = setTimeout(() => {
        try {
          ws.terminate();
        } catch {
          // The socket is already gone.
        }
      }, 2000);
      killer.unref?.();
    }, LIMITS.handshakeTimeoutMs);
    timer.unref?.();
    this.pendingSockets.set(ws, { connectedAt: Date.now(), timer });
    ws.on("message", (data, isBinary) => {
      try {
        this.handleMessage(ws, data, isBinary);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unexpected hub error.";
        this.sendError(ws, "HUB_ERROR", message);
        this.logger?.error(`[hub] ${message}`);
      }
    });
    ws.on("close", () => this.handleClose(ws));
    ws.on("error", () => {
      // A close event always follows. Cleanup happens there.
    });
  }

  private clearPending(ws: WebSocket): void {
    const pending = this.pendingSockets.get(ws);
    if (pending) clearTimeout(pending.timer);
    this.pendingSockets.delete(ws);
  }

  private handleClose(ws: WebSocket): void {
    this.clearPending(ws);

    const clientId = this.socketClients.get(ws);
    if (clientId) {
      this.socketClients.delete(ws);
      const client = this.clients.get(clientId);
      if (client) {
        this.clients.delete(clientId);
        this.cancelOrphanedJobs(clientId);
        this.pushEvent("client", "info", `${client.view.name} left the workspace`);
        this.logger?.log(`[hub] client left: ${client.view.name}`);
        this.scheduleSnapshot();
      }
      return;
    }

    const host = this.socketHosts.get(ws);
    if (host) {
      this.socketHosts.delete(ws);
      this.hosts.delete(host.view.id);
      for (const jobId of [...host.activeJobIds]) {
        const job = this.jobs.get(jobId);
        if (job) {
          this.failJob(
            job,
            "HOST_DISCONNECTED",
            `${host.view.name} went offline before it finished the job.`,
            false,
          );
        }
      }
      this.pushEvent("host", "warn", `${host.view.name} went offline`);
      this.logger?.log(`[hub] host left: ${host.view.name}`);
      this.drainQueue();
      this.scheduleSnapshot();
    }
  }

  private maintenance(): void {
    const now = Date.now();
    for (const host of [...this.hosts.values()]) {
      if (this.socketHosts.get(host.ws) !== host) continue;
      if (now - host.view.lastSeen > LIMITS.hostStaleMs) {
        this.logger?.warn(`[hub] host timed out: ${host.view.name}`);
        try {
          host.ws.terminate();
        } catch {
          // close handler will run if it has not already.
        }
        continue;
      }
      if (now - host.lastPingSentAt >= LIMITS.hostPingMs - 500) {
        this.sendPing(host);
      }
    }
  }

  private sendPing(host: HostRecord): void {
    host.lastPingSentAt = Date.now();
    this.sendToAgent(host, { type: "ping", t: host.lastPingSentAt });
  }

  /* ---------------------------------------------------------------- */
  /* Wire handling                                                    */
  /* ---------------------------------------------------------------- */

  private handleMessage(ws: WebSocket, data: RawData, isBinary: boolean): void {
    if (isBinary) {
      const buffer = toBuffer(data);
      this.handleBinary(ws, buffer);
      return;
    }

    const text = toBuffer(data).toString("utf8");
    if (text.length > LIMITS.maxMessageChars) {
      this.sendError(ws, "MESSAGE_TOO_LARGE", "Message is too large.");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.sendError(ws, "BAD_JSON", "Message is not valid JSON.");
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      this.sendError(ws, "BAD_MESSAGE", "Message must be an object with a type.");
      return;
    }

    const clientId = this.socketClients.get(ws);
    const host = this.socketHosts.get(ws);
    if (!clientId && !host) {
      if (parsed.type === "client.hello") {
        this.handleClientHello(ws, parsed);
      } else if (parsed.type === "agent.hello") {
        this.handleAgentHello(ws, parsed);
      } else {
        this.sendError(ws, "NOT_REGISTERED", "Send a hello message first.");
      }
      return;
    }

    if (clientId) {
      this.handleClientMessage(ws, clientId, parsed as unknown as ClientToHubMessage);
    } else if (host) {
      this.handleAgentMessage(host, parsed);
    }
  }

  private handleClientHello(ws: WebSocket, msg: Record<string, unknown>): void {
    if (msg.protocol !== PROTOCOL_VERSION) {
      this.sendError(ws, "PROTOCOL_MISMATCH", `Atlas hub speaks protocol ${PROTOCOL_VERSION}.`);
      ws.close(4001, "Protocol mismatch");
      return;
    }
    if (!this.roomMatches(msg.room)) {
      this.sendError(ws, "ROOM_NOT_FOUND", "That invite code is not valid for this hub.");
      ws.close(4004, "Room not found");
      return;
    }
    if (this.clients.size >= LIMITS.maxClients) {
      this.sendError(ws, "ROOM_FULL", "This workspace has too many screens.");
      ws.close(4008, "Room full");
      return;
    }
    const client = isRecord(msg.client) ? msg.client : {};
    const kind: ClientKind = isClientKind(client.kind) ? client.kind : "desktop";
    const fallbackName = kind === "phone" ? "Phone" : kind === "tablet" ? "Tablet" : "Browser";
    const view: ClientView = {
      id: newId("screen"),
      name: cleanText(client.name, 48, fallbackName),
      kind,
      ...(typeof client.platform === "string" && client.platform.length > 0
        ? { platform: cleanText(client.platform, 64, "") }
        : {}),
      joinedAt: Date.now(),
    };
    const record: ClientRecord = { view, ws };
    this.clients.set(view.id, record);
    this.socketClients.set(ws, view.id);
    this.clearPending(ws);

    this.pushEvent("client", "info", `${view.name} joined the workspace`, this.describeClient(view));
    this.logger?.log(`[hub] client joined: ${view.name} (${view.kind})`);
    this.sendToClient(ws, {
      type: "client.welcome",
      protocol: PROTOCOL_VERSION,
      clientId: view.id,
      snapshot: this.getSnapshot(),
    });
    this.scheduleSnapshot();
  }

  private handleAgentHello(ws: WebSocket, msg: Record<string, unknown>): void {
    if (msg.protocol !== PROTOCOL_VERSION) {
      this.sendError(ws, "PROTOCOL_MISMATCH", `Atlas hub speaks protocol ${PROTOCOL_VERSION}.`);
      ws.close(4001, "Protocol mismatch");
      return;
    }
    if (!this.roomMatches(msg.room)) {
      this.sendError(ws, "ROOM_NOT_FOUND", "That room code is not valid for this hub.");
      ws.close(4004, "Room not found");
      return;
    }
    if (this.hosts.size >= LIMITS.maxHosts) {
      this.sendError(ws, "ROOM_FULL", "This workspace already has the maximum number of hosts.");
      ws.close(4008, "Room full");
      return;
    }
    if (!isValidHostSpecs(msg.specs)) {
      this.sendError(ws, "BAD_SPECS", "The host sent an invalid hardware description.");
      ws.close(4002, "Bad specs");
      return;
    }
    if (!Array.isArray(msg.apps) || !Array.isArray(msg.actions)) {
      this.sendError(ws, "BAD_SPECS", "The host must list its apps and actions.");
      ws.close(4002, "Bad specs");
      return;
    }
    const apps = [...new Set(msg.apps.filter(isAppId))];
    const actions = [...new Set(msg.actions.filter(isKernelAction))];
    const specs: HostSpecs = { ...msg.specs, name: cleanText(msg.specs.name, 48, "Computer") };
    const now = Date.now();
    const view: HostView = {
      ...specs,
      id: newId("host"),
      apps,
      actions,
      load: { activeJobs: 0, cpuPercent: 0, freeMemoryBytes: specs.memoryBytes },
      latencyMs: null,
      connectedAt: now,
      lastSeen: now,
    };
    const record: HostRecord = {
      view,
      ws,
      activeJobIds: new Set(),
      lastPingSentAt: now,
    };
    this.hosts.set(view.id, record);
    this.socketHosts.set(ws, record);
    this.clearPending(ws);

    this.sendToAgent(record, {
      type: "agent.welcome",
      protocol: PROTOCOL_VERSION,
      hostId: view.id,
      heartbeatMs: LIMITS.agentHeartbeatMs,
      hubVersion: this.hubVersion,
    });
    this.sendPing(record);
    this.drainQueue();
    this.pushEvent(
      "host",
      "good",
      `${view.name} joined as a compute host`,
      `${view.threads} threads · ${formatBytes(view.memoryBytes)} memory`,
    );
    this.logger?.log(
      `[hub] host joined: ${view.name} · ${view.threads} threads · ${formatBytes(view.memoryBytes)} memory`,
    );
    this.scheduleSnapshot();
  }

  private handleClientMessage(ws: WebSocket, clientId: string, msg: ClientToHubMessage): void {
    if (!isRecord(msg) || typeof msg.type !== "string") return;
    switch (msg.type) {
      case "job.submit":
        this.handleJobSubmit(ws, clientId, msg as unknown as Record<string, unknown>);
        break;
      case "job.cancel":
        this.handleJobCancel(clientId, msg.jobId);
        break;
      case "client.hello":
        this.sendError(ws, "ALREADY_REGISTERED", "This socket is already registered.");
        break;
      default:
        this.sendError(ws, "UNKNOWN_MESSAGE", "Unknown message type.");
    }
  }

  private handleAgentMessage(host: HostRecord, msg: Record<string, unknown>): void {
    if (typeof msg.type !== "string") return;
    switch (msg.type) {
      case "agent.heartbeat": {
        const load = isRecord(msg.load) ? msg.load : {};
        const cpu = typeof load.cpuPercent === "number" && Number.isFinite(load.cpuPercent)
          ? Math.min(100, Math.max(0, load.cpuPercent))
          : host.view.load.cpuPercent;
        const free = typeof load.freeMemoryBytes === "number" && Number.isFinite(load.freeMemoryBytes)
          ? Math.max(0, Math.min(host.view.memoryBytes, load.freeMemoryBytes))
          : host.view.load.freeMemoryBytes;
        host.view.load = { activeJobs: host.activeJobIds.size, cpuPercent: cpu, freeMemoryBytes: free };
        host.view.lastSeen = Date.now();
        this.scheduleSnapshot();
        break;
      }
      case "pong": {
        if (typeof msg.t === "number") {
          const latency = Date.now() - msg.t;
          if (Number.isFinite(latency)) host.view.latencyMs = Math.min(10_000, Math.max(0, Math.round(latency)));
        }
        host.view.lastSeen = Date.now();
        this.scheduleSnapshot();
        break;
      }
      case "job.accepted": {
        const job = typeof msg.jobId === "string" ? this.jobs.get(msg.jobId) : undefined;
        if (!job || job.view.hostId !== host.view.id || job.view.status !== "assigned") break;
        job.view.status = "running";
        job.view.startedAt = Date.now();
        this.scheduleSnapshot();
        break;
      }
      case "job.progress": {
        const job = typeof msg.jobId === "string" ? this.jobs.get(msg.jobId) : undefined;
        if (!job || job.view.hostId !== host.view.id) break;
        if (job.view.status !== "assigned" && job.view.status !== "running") break;
        const raw = typeof msg.progress === "number" && Number.isFinite(msg.progress) ? msg.progress : 0;
        const progress = Math.min(1, Math.max(0, raw));
        const note = typeof msg.note === "string" ? cleanText(msg.note, 80, "") : "";
        job.view.progress = progress;
        const client = this.clients.get(job.view.clientId);
        if (client) {
          this.sendToClient(client.ws, {
            type: "job.progress",
            jobId: job.view.id,
            progress,
            ...(note ? { note } : {}),
          });
        }
        this.scheduleSnapshot();
        break;
      }
      case "job.result": {
        this.handleAgentResult(host, msg);
        break;
      }
      case "job.error": {
        const job = typeof msg.jobId === "string" ? this.jobs.get(msg.jobId) : undefined;
        if (!job || job.view.hostId !== host.view.id) break;
        if (FINISHED_STATUSES.has(job.view.status)) break;
        const code = cleanText(msg.code, 40, "JOB_FAILED");
        const message = cleanText(msg.message, 240, "The computer could not finish the job.");
        this.failJob(job, code, message, false);
        break;
      }
      case "agent.hello":
        // Duplicate hello on a registered host is harmless. Ignore it.
        break;
      default:
        break;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Jobs                                                             */
  /* ---------------------------------------------------------------- */

  private handleJobSubmit(ws: WebSocket, clientId: string, msg: Record<string, unknown>): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    const jobId = msg.jobId;
    const appId = msg.appId;
    const action = msg.action;
    if (typeof jobId !== "string" || !/^[A-Za-z0-9_-]{6,80}$/.test(jobId)) {
      this.sendError(ws, "BAD_JOB", "Job id is invalid.");
      return;
    }
    if (this.jobs.has(jobId)) {
      this.sendError(ws, "DUPLICATE_JOB", "That job id already exists.");
      return;
    }
    if (!isAppId(appId) || !isKernelAction(action) || !actionMatchesApp(appId, action)) {
      this.sendJobErrorToSocket(ws, jobId, "BAD_JOB", "That app and action do not match.");
      return;
    }
    if (!isRecord(msg.payload)) {
      this.sendJobErrorToSocket(ws, jobId, "BAD_JOB", "Job payload must be an object.");
      return;
    }
    const spec = ACTION_SPECS[action];
    const hasBinary = msg.hasBinary === true;
    const binaryBytes = hasBinary ? msg.binaryBytes : 0;
    if (
      hasBinary &&
      (typeof binaryBytes !== "number" ||
        !Number.isInteger(binaryBytes) ||
        binaryBytes <= 0 ||
        binaryBytes > spec.maxInputBytes)
    ) {
      this.sendJobErrorToSocket(ws, jobId, "BAD_JOB", "Binary payload size is not valid for this action.");
      return;
    }
    if (!hasBinary && spec.maxInputBytes > 0 && action === "image.effect") {
      this.sendJobErrorToSocket(ws, jobId, "BAD_JOB", "Image work needs pixel data.");
      return;
    }
    const preferHostId = typeof msg.preferHostId === "string" ? msg.preferHostId : undefined;

    const now = Date.now();
    const host = this.chooseHost(appId, action, preferHostId);
    const hasCapableHost = host !== null || this.hasCapableHost(appId, action);
    const view: JobSummary = {
      id: jobId,
      appId,
      action,
      status: host ? "assigned" : hasCapableHost ? "queued" : "unassigned",
      clientId,
      clientName: client.view.name,
      createdAt: now,
      progress: 0,
      bytesIn: typeof binaryBytes === "number" ? binaryBytes : 0,
    };
    const job: JobRecord = {
      view,
      payload: msg.payload as Record<string, unknown>,
      ...(preferHostId ? { preferHostId } : {}),
      hasInputBinary: hasBinary,
      requestedBinaryBytes: typeof binaryBytes === "number" ? binaryBytes : 0,
      bufferedBinary: null,
      binaryForwarded: false,
      outputForwarded: false,
      timeout: null,
    };
    this.jobs.set(jobId, job);
    this.pruneJobs();

    if (!host) {
      if (hasCapableHost) {
        this.queuedJobs.push(jobId);
        job.timeout = this.startJobTimer(job, spec.timeoutMs);
        this.pushEvent(
          "job",
          "info",
          `${client.view.name} queued ${appName(appId)}`,
          "All compatible computers are busy",
        );
        this.logger?.log(`[hub] job ${jobId}: queued (${action})`);
        this.scheduleSnapshot();
        return;
      }
      view.error = "No computer is online for this app.";
      view.finishedAt = now;
      view.durationMs = 0;
      this.sendToClient(ws, {
        type: "job.error",
        jobId,
        code: "NO_HOST",
        message: "No computer is online for this app. Use this device instead.",
      });
      this.pushEvent(
        "job",
        "warn",
        `${client.view.name} used this device for ${appName(appId)}`,
        "No compute host was free",
      );
      this.scheduleSnapshot();
      return;
    }

    this.assignJob(job, host, spec.timeoutMs, false);
    this.scheduleSnapshot();
  }

  private startJobTimer(job: JobRecord, timeoutMs: number): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      const active = this.jobs.get(job.view.id);
      if (active && !FINISHED_STATUSES.has(active.view.status)) {
        this.failJob(active, "TIMEOUT", `${active.view.hostName ?? "The computer"} took too long to answer.`, true);
      }
    }, timeoutMs);
    timer.unref?.();
    return timer;
  }

  private assignJob(job: JobRecord, host: HostRecord, timeoutMs: number, queued: boolean): void {
    const now = Date.now();
    const queueWaitMs = queued ? Math.max(0, now - job.view.createdAt) : 0;
    job.view.status = "assigned";
    job.view.hostId = host.view.id;
    job.view.hostName = host.view.name;
    job.view.assignedAt = now;
    job.view.queueWaitMs = queueWaitMs;
    host.activeJobIds.add(job.view.id);
    host.view.load = { ...host.view.load, activeJobs: host.activeJobIds.size };

    const client = this.clients.get(job.view.clientId);
    if (client) {
      this.sendToClient(client.ws, {
        type: "job.assigned",
        jobId: job.view.id,
        hostId: host.view.id,
        hostName: host.view.name,
        queueWaitMs,
      });
    }
    this.sendToAgent(host, {
      type: "job.run",
      jobId: job.view.id,
      appId: job.view.appId,
      action: job.view.action,
      payload: job.payload,
      hasBinary: job.hasInputBinary,
      ...(job.hasInputBinary ? { binaryBytes: job.requestedBinaryBytes } : {}),
      timeoutMs,
    });
    if (job.bufferedBinary) {
      if (host.ws.readyState === 1) {
        try {
          host.ws.send(job.bufferedBinary, { binary: true });
          job.binaryForwarded = true;
        } catch {
          // The close handler will fail the job if the host is gone.
        }
      }
      job.bufferedBinary = null;
    }
    if (!job.timeout) job.timeout = this.startJobTimer(job, timeoutMs);

    const detail = job.hasInputBinary
      ? `${job.view.action} · ${formatBytes(job.requestedBinaryBytes)}`
      : job.view.action;
    this.pushEvent(
      "job",
      "info",
      `${job.view.clientName} sent ${appName(job.view.appId)} to ${host.view.name}`,
      detail,
    );
    this.logger?.log(`[hub] job ${job.view.id}: ${job.view.clientName} -> ${host.view.name} (${job.view.action})`);
  }

  private handleAgentResult(host: HostRecord, msg: Record<string, unknown>): void {
    const job = typeof msg.jobId === "string" ? this.jobs.get(msg.jobId) : undefined;
    if (!job || job.view.hostId !== host.view.id) return;
    if (job.view.status !== "assigned" && job.view.status !== "running") return;

    const raw = msg.result;
    if (
      !isRecord(raw) ||
      typeof raw.summary !== "string" ||
      !isRecord(raw.metrics) ||
      typeof raw.metrics.computeMs !== "number" ||
      !Number.isFinite(raw.metrics.computeMs) ||
      !isRecord(raw.output) ||
      typeof raw.hasBinary !== "boolean"
    ) {
      this.failJob(job, "BAD_RESULT", `${host.view.name} sent an invalid result.`, true);
      return;
    }
    const spec = ACTION_SPECS[job.view.action];
    const hasBinary = raw.hasBinary;
    const binaryBytes = hasBinary ? raw.binaryBytes : 0;
    if (
      hasBinary &&
      (typeof binaryBytes !== "number" ||
        !Number.isInteger(binaryBytes) ||
        binaryBytes <= 0 ||
        binaryBytes > spec.maxOutputBytes)
    ) {
      this.failJob(job, "BAD_RESULT", `${host.view.name} sent an invalid output size.`, true);
      return;
    }
    const metrics: { computeMs: number; [key: string]: number } = { computeMs: raw.metrics.computeMs };
    for (const [key, value] of Object.entries(raw.metrics)) {
      if (typeof value === "number" && Number.isFinite(value)) metrics[key] = value;
    }
    const result: JobResultPayload = {
      summary: cleanText(raw.summary, 200, "Job finished."),
      metrics,
      output: raw.output,
      hasBinary,
      ...(hasBinary ? { binaryBytes: binaryBytes as number } : {}),
    };

    const now = Date.now();
    if (job.timeout) clearTimeout(job.timeout);
    job.timeout = null;
    job.view.status = "done";
    job.view.finishedAt = now;
    job.view.durationMs = now - job.view.createdAt;
    job.view.computeMs = Math.max(0, metrics.computeMs);
    job.view.progress = 1;
    job.view.summary = result.summary;
    job.view.bytesOut = hasBinary ? (binaryBytes as number) : 0;
    job.outputForwarded = !hasBinary;
    this.releaseHost(job);

    const client = this.clients.get(job.view.clientId);
    if (client) {
      this.sendToClient(client.ws, {
        type: "job.result",
        jobId: job.view.id,
        hostId: host.view.id,
        hostName: host.view.name,
        result,
        totalMs: job.view.durationMs,
        queueWaitMs: job.view.queueWaitMs ?? 0,
      });
    }

    const returnDetail = hasBinary
      ? `${Math.round(metrics.computeMs)} ms compute · ${formatBytes(binaryBytes as number)} returned`
      : `${Math.round(metrics.computeMs)} ms compute`;
    this.pushEvent(
      "job",
      "good",
      `${host.view.name} finished ${appName(job.view.appId)} for ${job.view.clientName}`,
      returnDetail,
    );
    this.logger?.log(
      `[hub] job ${job.view.id} done on ${host.view.name}: ${Math.round(metrics.computeMs)} ms compute, ${job.view.durationMs} ms total`,
    );
    this.scheduleSnapshot();
  }

  private handleJobCancel(clientId: string, jobId: unknown): void {
    if (typeof jobId !== "string") return;
    const job = this.jobs.get(jobId);
    if (!job || job.view.clientId !== clientId) return;
    if (FINISHED_STATUSES.has(job.view.status)) return;
    const host = job.view.hostId ? this.hosts.get(job.view.hostId) : undefined;
    if (host) this.sendToAgent(host, { type: "job.cancel", jobId });
    if (job.timeout) clearTimeout(job.timeout);
    job.timeout = null;
    job.view.status = "cancelled";
    job.view.finishedAt = Date.now();
    job.view.durationMs = job.view.finishedAt - job.view.createdAt;
    job.view.error = "Cancelled by the app.";
    this.releaseHost(job);
    const client = this.clients.get(clientId);
    if (client) this.sendToClient(client.ws, { type: "job.cancelled", jobId });
    this.pushEvent("job", "info", `${job.view.clientName} cancelled ${appName(job.view.appId)}`);
    this.scheduleSnapshot();
  }

  private failJob(job: JobRecord, code: string, message: string, cancelHost: boolean): void {
    if (FINISHED_STATUSES.has(job.view.status)) return;
    const host = job.view.hostId ? this.hosts.get(job.view.hostId) : undefined;
    if (cancelHost && host) this.sendToAgent(host, { type: "job.cancel", jobId: job.view.id });
    if (job.timeout) clearTimeout(job.timeout);
    job.timeout = null;
    const now = Date.now();
    job.view.status = "error";
    job.view.error = message;
    job.view.finishedAt = now;
    job.view.durationMs = now - job.view.createdAt;
    this.releaseHost(job);
    const client = this.clients.get(job.view.clientId);
    if (client) {
      this.sendToClient(client.ws, { type: "job.error", jobId: job.view.id, code, message });
    }
    this.pushEvent(
      "job",
      "warn",
      `${appName(job.view.appId)} failed for ${job.view.clientName}`,
      message,
    );
    this.logger?.warn(`[hub] job ${job.view.id} failed (${code}): ${message}`);
    this.scheduleSnapshot();
  }

  private releaseHost(job: JobRecord): void {
    this.removeQueued(job.view.id);
    job.bufferedBinary = null;
    const hostId = job.view.hostId;
    const host = hostId ? this.hosts.get(hostId) : undefined;
    if (host) {
      host.activeJobIds.delete(job.view.id);
      host.view.load = { ...host.view.load, activeJobs: host.activeJobIds.size };
    }
    this.drainQueue();
  }

  private removeQueued(jobId: string): void {
    const index = this.queuedJobs.indexOf(jobId);
    if (index !== -1) this.queuedJobs.splice(index, 1);
  }

  private hasCapableHost(appId: AppId, action: KernelAction): boolean {
    for (const host of this.hosts.values()) {
      if (host.ws.readyState === 1 && hostSupports(host.view, appId, action)) return true;
    }
    return false;
  }

  /** Assigns queued jobs in order to free compatible hosts, and fails jobs that lost every host. */
  private drainQueue(): void {
    if (this.queuedJobs.length === 0) return;
    const ids = this.queuedJobs.splice(0, this.queuedJobs.length);
    const remaining: string[] = [];
    for (const id of ids) {
      const job = this.jobs.get(id);
      if (!job || FINISHED_STATUSES.has(job.view.status)) continue;
      const host = this.chooseHost(job.view.appId, job.view.action, job.preferHostId);
      if (host) {
        this.assignJob(job, host, ACTION_SPECS[job.view.action].timeoutMs, true);
      } else if (this.hasCapableHost(job.view.appId, job.view.action)) {
        remaining.push(id);
      } else {
        this.failJob(job, "NO_HOST", "No computer is online for this app.", false);
      }
    }
    this.queuedJobs.push(...remaining);
  }

  private cancelOrphanedJobs(clientId: string): void {
    for (const job of this.jobs.values()) {
      if (job.view.clientId !== clientId) continue;
      if (FINISHED_STATUSES.has(job.view.status)) continue;
      const host = job.view.hostId ? this.hosts.get(job.view.hostId) : undefined;
      if (host) this.sendToAgent(host, { type: "job.cancel", jobId: job.view.id });
      if (job.timeout) clearTimeout(job.timeout);
      job.timeout = null;
      job.view.status = "cancelled";
      job.view.finishedAt = Date.now();
      job.view.durationMs = job.view.finishedAt - job.view.createdAt;
      job.view.error = "The screen disconnected.";
      this.releaseHost(job);
    }
  }

  private chooseHost(appId: AppId, action: KernelAction, preferHostId?: string): HostRecord | null {
    let best: HostRecord | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const host of this.hosts.values()) {
      if (host.ws.readyState !== 1) continue;
      if (!hostSupports(host.view, appId, action)) continue;
      if (host.activeJobIds.size >= host.view.maxJobs) continue;
      const memRatio =
        host.view.memoryBytes > 0
          ? Math.min(1, Math.max(0, host.view.load.freeMemoryBytes / host.view.memoryBytes))
          : 0;
      let score =
        host.activeJobIds.size * 140 +
        host.view.load.cpuPercent * 0.9 +
        (host.view.latencyMs ?? 40) * 0.12 +
        (1 - memRatio) * 30;
      if (preferHostId && host.view.id === preferHostId) score -= 10_000;
      if (score < bestScore) {
        bestScore = score;
        best = host;
      }
    }
    return best;
  }

  /* ---------------------------------------------------------------- */
  /* Binary forwarding                                                */
  /* ---------------------------------------------------------------- */

  private handleBinary(ws: WebSocket, buffer: Buffer): void {
    let frame: ReturnType<typeof decodeBinaryFrame>;
    try {
      frame = decodeBinaryFrame(buffer);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Bad binary frame.";
      this.sendError(ws, "BAD_FRAME", message);
      return;
    }

    const clientId = this.socketClients.get(ws);
    const host = this.socketHosts.get(ws);

    if (clientId) {
      if (frame.header.purpose !== "input") {
        this.sendError(ws, "BAD_FRAME", "A screen can only send input data.");
        return;
      }
      const job = this.jobs.get(frame.header.jobId);
      if (!job || job.view.clientId !== clientId) {
        this.sendError(ws, "BAD_FRAME", "Binary data does not belong to an active job.");
        return;
      }
      if (job.view.status === "queued") {
        if (!job.hasInputBinary || job.bufferedBinary) {
          this.failJob(job, "BAD_FRAME", "Unexpected input data for this job.", true);
          return;
        }
        if (frame.body.byteLength !== (job.view.bytesIn ?? 0)) {
          this.failJob(job, "BAD_FRAME", "Input data size does not match the job.", true);
          return;
        }
        job.bufferedBinary = Buffer.from(buffer);
        return;
      }
      if (job.view.status !== "assigned" && job.view.status !== "running") {
        return;
      }
      if (!job.hasInputBinary || job.binaryForwarded) {
        this.failJob(job, "BAD_FRAME", "Unexpected input data for this job.", true);
        return;
      }
      if (frame.body.byteLength !== (job.view.bytesIn ?? 0)) {
        this.failJob(job, "BAD_FRAME", "Input data size does not match the job.", true);
        return;
      }
      const target = job.view.hostId ? this.hosts.get(job.view.hostId) : undefined;
      if (!target || target.ws.readyState !== 1) {
        this.failJob(job, "HOST_DISCONNECTED", "The computer went offline before the data arrived.", false);
        return;
      }
      job.binaryForwarded = true;
      target.ws.send(buffer, { binary: true });
      return;
    }

    if (host) {
      if (frame.header.purpose !== "output") {
        this.sendError(ws, "BAD_FRAME", "A host can only send output data.");
        return;
      }
      const job = this.jobs.get(frame.header.jobId);
      if (!job || job.view.hostId !== host.view.id) {
        this.sendError(ws, "BAD_FRAME", "Output data does not belong to an active job.");
        return;
      }
      if (job.view.status !== "done" && job.view.status !== "running" && job.view.status !== "assigned") {
        return;
      }
      if (job.outputForwarded) {
        this.failJob(job, "BAD_FRAME", "The host sent output data twice.", true);
        return;
      }
      if (frame.body.byteLength !== (job.view.bytesOut ?? 0)) {
        this.failJob(job, "BAD_FRAME", "Output data size does not match the result.", true);
        return;
      }
      const client = this.clients.get(job.view.clientId);
      job.outputForwarded = true;
      if (client && client.ws.readyState === 1) {
        client.ws.send(buffer, { binary: true });
      }
      return;
    }

    this.sendError(ws, "NOT_REGISTERED", "Send a hello message before binary data.");
  }

  /* ---------------------------------------------------------------- */
  /* Small helpers                                                    */
  /* ---------------------------------------------------------------- */

  private roomMatches(value: unknown): boolean {
    if (value === undefined || value === null || value === "") return true;
    return typeof value === "string" && value.trim().toUpperCase() === this.room.code.toUpperCase();
  }

  private hostView(host: HostRecord): HostView {
    return {
      ...host.view,
      apps: [...host.view.apps],
      actions: [...host.view.actions],
      load: { ...host.view.load, activeJobs: host.activeJobIds.size },
    };
  }

  private describeClient(view: ClientView): string | undefined {
    const device = view.kind === "phone" ? "Phone" : view.kind === "tablet" ? "Tablet" : "Browser";
    return view.platform ? `${device} · ${view.platform}` : device;
  }

  private pushEvent(
    kind: ActivityEvent["kind"],
    tone: ActivityEvent["tone"],
    message: string,
    detail?: string,
  ): void {
    this.events.unshift({
      id: newId("evt"),
      at: Date.now(),
      kind,
      tone,
      message,
      ...(detail ? { detail } : {}),
    });
    if (this.events.length > LIMITS.maxEvents) this.events.length = LIMITS.maxEvents;
  }

  private pruneJobs(): void {
    if (this.jobs.size <= LIMITS.maxJobs) return;
    const finished = [...this.jobs.values()]
      .filter((job) => FINISHED_STATUSES.has(job.view.status))
      .sort((a, b) => a.view.createdAt - b.view.createdAt);
    while (this.jobs.size > LIMITS.maxJobs && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) this.jobs.delete(oldest.view.id);
    }
  }

  private scheduleSnapshot(): void {
    if (this.snapshotTimer) return;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      const text = JSON.stringify({ type: "snapshot", snapshot: this.getSnapshot() });
      for (const client of this.clients.values()) {
        if (client.ws.readyState === 1) {
          try {
            client.ws.send(text);
          } catch {
            // The close handler will remove dead sockets.
          }
        }
      }
    }, 70);
    this.snapshotTimer.unref?.();
  }

  private sendToClient(ws: WebSocket, message: HubToClientMessage): void {
    if (ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The close handler will remove dead sockets.
    }
  }

  private sendToAgent(host: HostRecord, message: HubToAgentMessage): void {
    if (host.ws.readyState !== 1) return;
    try {
      host.ws.send(JSON.stringify(message));
    } catch {
      // The close handler will remove dead sockets.
    }
  }

  private sendError(ws: WebSocket, code: string, message: string): void {
    this.sendToClient(ws, { type: "error", code, message });
  }

  private sendJobErrorToSocket(ws: WebSocket, jobId: string, code: string, message: string): void {
    this.sendToClient(ws, { type: "job.error", jobId, code, message });
  }
}

