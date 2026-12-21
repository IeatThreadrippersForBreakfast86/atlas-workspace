export {
  LINK_PROBE_BYTES,
  LinkProbeError,
  measureHubLink,
  type LinkProbeProgress,
  type LinkProbeStage,
  type LinkSample,
  type MeasureHubLinkOptions,
} from "./link-probe";
export {
  DEFAULT_HUB_PORT,
  LINK_GUIDE,
  assessLink,
  fitPhotoSize,
  formatMbps,
  hubSocketUrl,
  normalizeHubUrl,
  normalizeRoomCode,
  parseHubConfig,
  photoTransferSeconds,
  type HubConfig,
  type LinkAssessment,
  type LinkGrade,
  type LinkMeasurement,
  type LinkTone,
} from "../lan";
import {
  ACTION_SPECS,
  PROTOCOL_VERSION,
  actionMatchesApp,
  decodeBinaryFrame,
  encodeBinaryFrame,
  hostSupports,
  isRecord,
  newId,
  type AppId,
  type ClientKind,
  type HostSpecs,
  type HostView,
  type HubToClientMessage,
  type JobResultPayload,
  type KernelAction,
  type RoomSnapshot,
} from "../protocol";

function hostSpecs(host: HostView): HostSpecs {
  const { id, apps, actions, load, latencyMs, connectedAt, lastSeen, ...specs } = host;
  return specs;
}

export class AtlasError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AtlasError";
  }
}

export type AtlasConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export interface AtlasClientState {
  status: AtlasConnectionStatus;
  snapshot: RoomSnapshot | null;
  clientId: string | null;
  error: AtlasError | null;
}

export interface AtlasClientOptions {
  /** Full WebSocket URL, for example ws://localhost:3000/ws */
  url: string;
  room?: string;
  client: {
    name: string;
    kind: ClientKind;
    platform?: string;
  };
  autoReconnect?: boolean;
}

export interface AtlasJobRequest {
  appId: AppId;
  action: KernelAction;
  payload: Record<string, unknown>;
  binary?: Uint8Array;
  preferHostId?: string;
  signal?: AbortSignal;
}

export interface AssignedHostInfo {
  hostId: string;
  hostName: string;
  queueWaitMs: number;
  /** Full host view, including hardware specs, when the snapshot already lists the host. */
  host?: HostView;
}

export interface AtlasJobCallbacks {
  onAssigned?: (info: AssignedHostInfo) => void;
  onProgress?: (progress: number, note?: string) => void;
}

export interface AtlasJobOutcome {
  jobId: string;
  ranOn: "host";
  host: { id: string; name: string; latencyMs: number | null; specs?: HostSpecs };
  summary: string;
  metrics: { computeMs: number; [key: string]: number };
  output: Record<string, unknown>;
  binary?: Uint8Array;
  computeMs: number;
  totalMs: number;
  queueWaitMs: number;
  transportMs: number;
}

interface PendingJob {
  jobId: string;
  appId: AppId;
  action: KernelAction;
  callbacks: AtlasJobCallbacks;
  timeoutMs: number;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  abortHandler?: () => void;
  resolve: (value: AtlasJobOutcome) => void;
  reject: (error: Error) => void;
  assigned?: { hostId: string; hostName: string; queueWaitMs: number };
  result?: {
    payload: JobResultPayload;
    hostId: string;
    hostName: string;
    totalMs: number;
    queueWaitMs: number;
  };
  binary?: Uint8Array;
}

type Listener = (payload: unknown) => void;

/**
 * Browser-side Atlas client. It keeps a live room snapshot, submits compute
 * jobs over WebSocket, and handles binary request/response data.
 */
export class AtlasClient {
  private readonly options: AtlasClientOptions;
  private readonly autoReconnect: boolean;
  private ws: WebSocket | null = null;
  private state: AtlasClientState = {
    status: "disconnected",
    snapshot: null,
    clientId: null,
    error: null,
  };
  private readonly pending = new Map<string, PendingJob>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 800;
  private manualClose = false;
  private fatal = false;

  constructor(options: AtlasClientOptions) {
    this.options = options;
    this.autoReconnect = options.autoReconnect !== false;
  }

  getState = (): AtlasClientState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    return this.on("state", listener as Listener);
  };

  on(event: "state" | "snapshot" | "error", listener: Listener): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }

  connect(): void {
    this.manualClose = false;
    this.fatal = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.reconnectDelay = 800;
    const previous = this.ws;
    this.ws = null;
    if (previous) {
      try {
        previous.close(1000, "Reconnecting");
      } catch {
        // The old socket is already closed.
      }
    }
    this.setState({ status: this.state.snapshot ? "reconnecting" : "connecting", error: null });
    this.openSocket();
  }

  disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close(1000, "Client disconnected");
      } catch {
        // Ignore.
      }
    }
    this.rejectAllPending(new AtlasError("DISCONNECTED", "Atlas was disconnected."));
    this.setState({ status: "disconnected" });
  }

  hostsFor(appId: AppId, action: KernelAction): HostView[] {
    const snapshot = this.state.snapshot;
    if (!snapshot) return [];
    return snapshot.hosts
      .filter((host) => hostSupports(host, appId, action))
      .sort((a, b) => {
        const fullA = a.maxJobs > 0 && a.load.activeJobs >= a.maxJobs ? 1 : 0;
        const fullB = b.maxJobs > 0 && b.load.activeJobs >= b.maxJobs ? 1 : 0;
        if (fullA !== fullB) return fullA - fullB;
        const loadA = a.load.activeJobs * 100 + a.load.cpuPercent;
        const loadB = b.load.activeJobs * 100 + b.load.cpuPercent;
        return loadA - loadB;
      });
  }

  submitJob(request: AtlasJobRequest, callbacks: AtlasJobCallbacks = {}): Promise<AtlasJobOutcome> {
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.state.status !== "connected") {
      return Promise.reject(new AtlasError("OFFLINE", "Atlas is not connected to a hub."));
    }
    if (!actionMatchesApp(request.appId, request.action)) {
      return Promise.reject(new AtlasError("BAD_JOB", "That app and action do not match."));
    }
    if (!isRecord(request.payload)) {
      return Promise.reject(new AtlasError("BAD_JOB", "Job payload must be an object."));
    }
    if (request.signal?.aborted) {
      return Promise.reject(new AtlasError("CANCELLED", "The job was cancelled."));
    }
    const spec = ACTION_SPECS[request.action];
    const binary = request.binary;
    const hasBinary = Boolean(binary && binary.byteLength > 0);
    if (hasBinary && binary!.byteLength > spec.maxInputBytes) {
      return Promise.reject(new AtlasError("PAYLOAD_TOO_LARGE", "Input data is too large for this action."));
    }
    if (!hasBinary && spec.maxInputBytes > 0 && request.action === "image.effect") {
      return Promise.reject(new AtlasError("BAD_JOB", "Image work needs pixel data."));
    }

    const jobId = newId("job");
    const timeoutMs = Math.max(5_000, Math.min(125_000, spec.timeoutMs + 10_000));

    return new Promise<AtlasJobOutcome>((resolve, reject) => {
      const entry: PendingJob = {
        jobId,
        appId: request.appId,
        action: request.action,
        callbacks,
        timeoutMs,
        resolve,
        reject,
        timer: setTimeout(() => {
          if (!this.pending.has(jobId)) return;
          this.send({ type: "job.cancel", jobId });
          this.rejectJob(jobId, new AtlasError("TIMEOUT", "The job did not finish in time."));
        }, timeoutMs),
      };
      if (request.signal) {
        entry.signal = request.signal;
        entry.abortHandler = () => {
          if (!this.pending.has(jobId)) return;
          this.send({ type: "job.cancel", jobId });
          this.rejectJob(jobId, new AtlasError("CANCELLED", "The job was cancelled."));
        };
        request.signal.addEventListener("abort", entry.abortHandler, { once: true });
      }
      this.pending.set(jobId, entry);

      try {
        socket.send(
          JSON.stringify({
            type: "job.submit",
            jobId,
            appId: request.appId,
            action: request.action,
            payload: request.payload,
            hasBinary,
            ...(hasBinary ? { binaryBytes: binary!.byteLength } : {}),
            ...(request.preferHostId ? { preferHostId: request.preferHostId } : {}),
          }),
        );
        if (hasBinary && binary) {
          const frame = encodeBinaryFrame({ jobId, purpose: "input" }, binary);
          socket.send(frame.buffer as ArrayBuffer);
        }
      } catch (error) {
        this.send({ type: "job.cancel", jobId });
        this.rejectJob(
          jobId,
          new AtlasError("SEND_FAILED", error instanceof Error ? error.message : "Could not send the job."),
        );
      }
    });
  }

  private openSocket(): void {
    if (this.manualClose) return;
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.options.url);
    } catch (error) {
      this.handleConnectFailure(error instanceof Error ? error.message : "Invalid hub URL.");
      return;
    }
    socket.binaryType = "arraybuffer";
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.reconnectDelay = 800;
      try {
        socket.send(
          JSON.stringify({
            type: "client.hello",
            protocol: PROTOCOL_VERSION,
            ...(this.options.room ? { room: this.options.room } : {}),
            client: this.options.client,
          }),
        );
      } catch {
        // The close handler will retry.
      }
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      if (event.data instanceof ArrayBuffer) {
        this.handleBinary(event.data);
        return;
      }
      if (typeof event.data === "string") {
        this.handleText(event.data);
      }
    };

    socket.onerror = () => {
      // Browsers hide the error details. The close handler decides what to do.
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.rejectAllPending(new AtlasError("CONNECTION_LOST", "The Atlas hub connection closed."));
      if (this.manualClose || this.fatal) {
        this.setState({
          status: "disconnected",
          error: this.fatal
            ? this.state.error
            : new AtlasError("DISCONNECTED", "Disconnected from the hub."),
        });
        return;
      }
      this.handleConnectFailure("Could not reach the Atlas hub.");
    };
  }

  private handleConnectFailure(message: string): void {
    if (this.manualClose) return;
    const error = new AtlasError("CONNECTION_LOST", message);
    if (!this.autoReconnect) {
      this.setState({ status: "disconnected", error });
      this.emit("error", error);
      return;
    }
    this.setState({ status: "reconnecting", error });
    this.emit("error", error);
    if (this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(8000, this.reconnectDelay * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  private handleText(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== "string") return;
    const msg = parsed as unknown as HubToClientMessage & Record<string, unknown>;
    switch (msg.type) {
      case "client.welcome": {
        this.setState({
          status: "connected",
          snapshot: msg.snapshot,
          clientId: msg.clientId,
          error: null,
        });
        this.emit("snapshot", msg.snapshot);
        return;
      }
      case "snapshot": {
        this.setState({ snapshot: msg.snapshot });
        this.emit("snapshot", msg.snapshot);
        return;
      }
      case "job.assigned": {
        const entry = this.pending.get(msg.jobId);
        if (!entry) return;
        const hostView = this.state.snapshot?.hosts.find((host) => host.id === msg.hostId);
        entry.assigned = {
          hostId: msg.hostId,
          hostName: msg.hostName,
          queueWaitMs: msg.queueWaitMs,
          ...(hostView ? { host: hostView } : {}),
        };
        entry.callbacks.onAssigned?.(entry.assigned);
        return;
      }
      case "job.progress": {
        const entry = this.pending.get(msg.jobId);
        if (!entry) return;
        entry.callbacks.onProgress?.(msg.progress, msg.note);
        return;
      }
      case "job.result": {
        const entry = this.pending.get(msg.jobId);
        if (!entry) return;
        entry.result = {
          payload: msg.result,
          hostId: msg.hostId,
          hostName: msg.hostName,
          totalMs: msg.totalMs,
          queueWaitMs: msg.queueWaitMs,
        };
        if (entry.result.payload.hasBinary) {
          if (entry.binary) this.completeJob(entry);
        } else {
          this.completeJob(entry);
        }
        return;
      }
      case "job.error": {
        this.rejectJob(msg.jobId, new AtlasError(msg.code, msg.message));
        return;
      }
      case "job.cancelled": {
        this.rejectJob(msg.jobId, new AtlasError("CANCELLED", "The job was cancelled."));
        return;
      }
      case "error": {
        const error = new AtlasError(msg.code, msg.message);
        if (msg.code === "ROOM_NOT_FOUND" || msg.code === "PROTOCOL_MISMATCH" || msg.code === "ROOM_FULL") {
          this.fatal = true;
          this.setState({ error });
          this.emit("error", error);
        } else {
          this.emit("error", error);
        }
        return;
      }
      default:
        return;
    }
  }

  private handleBinary(buffer: ArrayBuffer): void {
    let frame: ReturnType<typeof decodeBinaryFrame>;
    try {
      frame = decodeBinaryFrame(new Uint8Array(buffer));
    } catch {
      return;
    }
    if (frame.header.purpose !== "output") return;
    const entry = this.pending.get(frame.header.jobId);
    if (!entry) return;
    entry.binary = new Uint8Array(frame.body);
    if (entry.result) {
      if (
        typeof entry.result.payload.binaryBytes === "number" &&
        entry.binary.byteLength !== entry.result.payload.binaryBytes
      ) {
        this.rejectJob(
          entry.jobId,
          new AtlasError("BAD_FRAME", "The returned data size does not match the result."),
        );
        return;
      }
      this.completeJob(entry);
    }
  }

  private completeJob(entry: PendingJob): void {
    if (!this.pending.has(entry.jobId) || !entry.result) return;
    const { payload, hostId, hostName, totalMs, queueWaitMs } = entry.result;
    const hostView = this.state.snapshot?.hosts.find((host) => host.id === hostId);
    const computeMs = Math.max(0, payload.metrics.computeMs);
    const transportMs = Math.max(0, totalMs - computeMs - queueWaitMs);
    const outcome: AtlasJobOutcome = {
      jobId: entry.jobId,
      ranOn: "host",
      host: {
        id: hostId,
        name: hostName,
        latencyMs: hostView?.latencyMs ?? null,
        ...(hostView ? { specs: hostSpecs(hostView) } : {}),
      },
      summary: payload.summary,
      metrics: payload.metrics,
      output: payload.output,
      ...(entry.binary ? { binary: entry.binary } : {}),
      computeMs,
      totalMs,
      queueWaitMs,
      transportMs,
    };
    this.cleanupPending(entry);
    entry.resolve(outcome);
  }

  private rejectJob(jobId: string, error: AtlasError): void {
    const entry = this.pending.get(jobId);
    if (!entry) return;
    this.cleanupPending(entry);
    entry.reject(error);
  }

  private rejectAllPending(error: AtlasError): void {
    for (const jobId of [...this.pending.keys()]) this.rejectJob(jobId, error);
  }

  private cleanupPending(entry: PendingJob): void {
    this.pending.delete(entry.jobId);
    clearTimeout(entry.timer);
    if (entry.signal && entry.abortHandler) {
      entry.signal.removeEventListener("abort", entry.abortHandler);
    }
  }

  private send(message: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(message));
    } catch {
      // The socket is closing; the close handler rejects pending jobs.
    }
  }

  private setState(patch: Partial<AtlasClientState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners.get("state") ?? []) listener(this.state);
  }

  private emit(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }
}

/* ------------------------------------------------------------------ */
/* App wrapper                                                         */
/* ------------------------------------------------------------------ */

export interface LocalTaskContext {
  onProgress: (progress: number, note?: string) => void;
  signal?: AbortSignal;
}

export interface LocalTaskResult {
  output: Record<string, unknown>;
  binary?: Uint8Array;
  summary: string;
  metrics: { computeMs: number; [key: string]: number };
}

export type LocalTaskRunner = (
  payload: Record<string, unknown>,
  binary: Uint8Array | undefined,
  context: LocalTaskContext,
) => Promise<LocalTaskResult>;

export interface AtlasAppTask {
  action: KernelAction;
  /** Optional same-device fallback. Omit it to require a compute host. */
  local?: LocalTaskRunner;
}

export interface AtlasAppDefinition {
  id: AppId;
  name: string;
  description?: string;
  tasks: Record<string, AtlasAppTask>;
}

/** Declare an app that Atlas can wrap. Tasks map to host kernels and optional local runners. */
export function defineAtlasApp<T extends AtlasAppDefinition>(definition: T): T {
  return definition;
}

export interface AtlasRunOptions {
  payload: Record<string, unknown>;
  binary?: Uint8Array;
  /** auto: host first, fall back to this device. host: require a host. local: never leave this device. */
  prefer?: "auto" | "host" | "local";
  preferHostId?: string;
  signal?: AbortSignal;
  onProgress?: (progress: number, note?: string) => void;
  onAssigned?: (info: AssignedHostInfo) => void;
  onFallback?: (reason: AtlasError) => void;
}

export interface AtlasRunResult {
  ranOn: "host" | "local";
  output: Record<string, unknown>;
  binary?: Uint8Array;
  summary: string;
  metrics: { computeMs: number; [key: string]: number };
  computeMs: number;
  totalMs: number;
  transportMs: number;
  queueWaitMs: number;
  host?: { id: string; name: string; latencyMs: number | null; specs?: HostSpecs };
  jobId?: string;
  fallbackReason?: string;
}

export interface WrappedAtlasApp {
  readonly definition: AtlasAppDefinition;
  run: (taskName: string, options: AtlasRunOptions) => Promise<AtlasRunResult>;
}

const FALLBACKABLE_CODES = new Set([
  "NO_HOST",
  "OFFLINE",
  "HOST_DISCONNECTED",
  "CONNECTION_LOST",
  "CONNECTION_CLOSED",
  "TIMEOUT",
  "BUSY",
  "WORKER_ERROR",
  "OUT_OF_MEMORY",
  "KERNEL_ERROR",
  "WORKER_EXITED",
  "JOB_FAILED",
  "SEND_FAILED",
]);

/** Wraps app definitions so their compute tasks run on the best host, or locally when needed. */
export class AtlasRuntime {
  constructor(public readonly client: AtlasClient) {}

  /** Online hosts that support one task, with their full hardware specs. Full hosts sort last. */
  hostsFor(definition: AtlasAppDefinition, taskName: string): HostView[] {
    const task = definition.tasks[taskName];
    if (!task) return [];
    return this.client.hostsFor(definition.id, task.action);
  }

  wrap(definition: AtlasAppDefinition): WrappedAtlasApp {
    const runtime = this;
    return {
      definition,
      async run(taskName, options) {
        return runtime.runTask(definition, taskName, options);
      },
    };
  }

  private async runTask(
    definition: AtlasAppDefinition,
    taskName: string,
    options: AtlasRunOptions,
  ): Promise<AtlasRunResult> {
    const task = definition.tasks[taskName];
    if (!task) throw new AtlasError("UNKNOWN_TASK", `${definition.name} has no task named "${taskName}".`);
    if (options.signal?.aborted) throw new AtlasError("CANCELLED", "The job was cancelled.");
    const prefer = options.prefer ?? "auto";

    if (prefer === "local") {
      if (!task.local) {
        throw new AtlasError("NO_LOCAL_RUNNER", `${definition.name} can only run on a host.`);
      }
      return this.runLocal(task, options);
    }

    const hosts = this.client.hostsFor(definition.id, task.action);
    if (hosts.length === 0) {
      if (prefer === "host") {
        throw new AtlasError("NO_HOST", "No computer is online for this app.");
      }
      if (!task.local) {
        throw new AtlasError("NO_HOST", "No computer is online for this app, and it has no local fallback.");
      }
      options.onFallback?.(new AtlasError("NO_HOST", "No computer is online. Using this device."));
      return this.runLocal(task, options, "NO_HOST");
    }

    try {
      const outcome = await this.client.submitJob(
        {
          appId: definition.id,
          action: task.action,
          payload: options.payload,
          ...(options.binary ? { binary: options.binary } : {}),
          ...(options.preferHostId ? { preferHostId: options.preferHostId } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        },
        {
          ...(options.onAssigned ? { onAssigned: options.onAssigned } : {}),
          ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        },
      );
      return {
        ranOn: "host",
        output: outcome.output,
        ...(outcome.binary ? { binary: outcome.binary } : {}),
        summary: outcome.summary,
        metrics: outcome.metrics,
        computeMs: outcome.computeMs,
        totalMs: outcome.totalMs,
        transportMs: outcome.transportMs,
        queueWaitMs: outcome.queueWaitMs,
        host: outcome.host,
        jobId: outcome.jobId,
      };
    } catch (error) {
      const atlasError =
        error instanceof AtlasError ? error : new AtlasError("JOB_FAILED", "The job could not finish.");
      if (
        prefer === "auto" &&
        task.local &&
        !options.signal?.aborted &&
        FALLBACKABLE_CODES.has(atlasError.code)
      ) {
        options.onFallback?.(atlasError);
        return this.runLocal(task, options, atlasError.code);
      }
      throw atlasError;
    }
  }

  private async runLocal(
    task: AtlasAppTask,
    options: AtlasRunOptions,
    fallbackReason?: string,
  ): Promise<AtlasRunResult> {
    if (!task.local) throw new AtlasError("NO_LOCAL_RUNNER", "This task has no local runner.");
    if (options.signal?.aborted) throw new AtlasError("CANCELLED", "The job was cancelled.");
    const startedAt = performance.now();
    let output: LocalTaskResult;
    try {
      output = await task.local(options.payload, options.binary, {
        onProgress: (progress, note) => options.onProgress?.(progress, note),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    } catch (error) {
      if (error instanceof AtlasError) throw error;
      throw new AtlasError("LOCAL_FAILED", error instanceof Error ? error.message : "This device could not finish the job.");
    }
    const totalMs = performance.now() - startedAt;
    const computeMs = Math.max(0, output.metrics.computeMs);
    return {
      ranOn: "local",
      output: output.output,
      ...(output.binary ? { binary: output.binary } : {}),
      summary: output.summary,
      metrics: output.metrics,
      computeMs,
      totalMs,
      transportMs: Math.max(0, totalMs - computeMs),
      queueWaitMs: 0,
      ...(fallbackReason ? { fallbackReason } : {}),
    };
  }
}
