/**
 * Atlas wire protocol.
 *
 * Two transports share one WebSocket:
 *  - JSON text frames carry control messages (presence, scheduling, results).
 *  - Binary frames carry bulk job data (for example raw RGBA pixels).
 *
 * The protocol is intentionally small and dependency-free so that agents,
 * the hub and browser clients can all speak the same language.
 */

export const PROTOCOL_VERSION = 1;
export const ATLAS_VERSION = "0.1.0";

export const APP_IDS = ["pixel-lab", "compute-lab"] as const;
export type AppId = (typeof APP_IDS)[number];

export const KERNEL_ACTIONS = ["image.effect", "compute.primes"] as const;
export type KernelAction = (typeof KERNEL_ACTIONS)[number];

export const IMAGE_EFFECTS = [
  { id: "dusk", name: "Golden hour", blurb: "Warm highlights, cool shadows and a soft glow." },
  { id: "noir", name: "Noir film", blurb: "Deep black and white with silver grain." },
  { id: "cyanotype", name: "Cyanotype", blurb: "Bold blueprint blue with crisp detail." },
] as const;
export type ImageEffect = (typeof IMAGE_EFFECTS)[number]["id"];

export interface AtlasAppInfo {
  id: AppId;
  name: string;
  action: KernelAction;
  tagline: string;
}

export const ATLAS_APPS: readonly AtlasAppInfo[] = [
  {
    id: "pixel-lab",
    name: "Pixel Lab",
    action: "image.effect",
    tagline: "Finish a photo with a nearby computer's spare power.",
  },
  {
    id: "compute-lab",
    name: "Prime Sprint",
    action: "compute.primes",
    tagline: "Race a large prime count on the host and on this device.",
  },
];

export interface ActionSpec {
  appId: AppId;
  timeoutMs: number;
  maxInputBytes: number;
  maxOutputBytes: number;
}

export const ACTION_SPECS: Record<KernelAction, ActionSpec> = {
  "image.effect": {
    appId: "pixel-lab",
    timeoutMs: 90_000,
    maxInputBytes: 48 * 1024 * 1024,
    maxOutputBytes: 48 * 1024 * 1024,
  },
  "compute.primes": {
    appId: "compute-lab",
    timeoutMs: 60_000,
    maxInputBytes: 0,
    maxOutputBytes: 0,
  },
};

export const LIMITS = {
  maxJobTimeoutMs: 120_000,
  maxImageBytes: 48 * 1024 * 1024,
  handshakeTimeoutMs: 10_000,
  maxClients: 64,
  maxHosts: 16,
  maxMessageChars: 256 * 1024,
  maxEvents: 80,
  maxJobs: 120,
  hostStaleMs: 15_000,
  agentHeartbeatMs: 3_000,
  hostPingMs: 8_000,
} as const;

export type ClientKind = "phone" | "tablet" | "desktop";

export interface HostSpecs {
  name: string;
  platform: string;
  arch: string;
  cpuModel: string;
  cores: number;
  threads: number;
  memoryBytes: number;
  gpu?: string;
  runtime: string;
  nodeVersion: string;
  maxJobs: number;
}

export interface HostLoad {
  activeJobs: number;
  cpuPercent: number;
  freeMemoryBytes: number;
}

export interface HostView extends HostSpecs {
  id: string;
  apps: AppId[];
  actions: KernelAction[];
  load: HostLoad;
  latencyMs: number | null;
  connectedAt: number;
  lastSeen: number;
}

export interface ClientView {
  id: string;
  name: string;
  kind: ClientKind;
  platform?: string;
  joinedAt: number;
}

export interface RoomInfo {
  name: string;
  code: string;
  createdAt: number;
}

export type JobStatus = "queued" | "assigned" | "running" | "done" | "error" | "cancelled" | "unassigned";

export interface JobSummary {
  id: string;
  appId: AppId;
  action: KernelAction;
  status: JobStatus;
  clientId: string;
  clientName: string;
  hostId?: string;
  hostName?: string;
  createdAt: number;
  assignedAt?: number;
  startedAt?: number;
  finishedAt?: number;
  durationMs?: number;
  computeMs?: number;
  queueWaitMs?: number;
  progress: number;
  summary?: string;
  error?: string;
  bytesIn?: number;
  bytesOut?: number;
}

export interface ActivityEvent {
  id: string;
  at: number;
  kind: "host" | "client" | "job" | "system" | "alert";
  tone: "info" | "good" | "warn";
  message: string;
  detail?: string;
}

export interface RoomSnapshot {
  room: RoomInfo;
  hosts: HostView[];
  clients: ClientView[];
  jobs: JobSummary[];
  events: ActivityEvent[];
  serverTime: number;
}

export interface JobResultPayload {
  summary: string;
  metrics: { computeMs: number; [key: string]: number };
  output: Record<string, unknown>;
  hasBinary: boolean;
  binaryBytes?: number;
}

/* ------------------------------------------------------------------ */
/* Client -> hub                                                       */
/* ------------------------------------------------------------------ */

export interface ClientHelloMessage {
  type: "client.hello";
  protocol: number;
  room?: string;
  client: {
    name: string;
    kind: ClientKind;
    platform?: string;
  };
}

export interface JobSubmitMessage {
  type: "job.submit";
  jobId: string;
  appId: AppId;
  action: KernelAction;
  payload: Record<string, unknown>;
  hasBinary: boolean;
  binaryBytes?: number;
  preferHostId?: string;
}

export interface JobCancelMessage {
  type: "job.cancel";
  jobId: string;
}

export type ClientToHubMessage = ClientHelloMessage | JobSubmitMessage | JobCancelMessage;

/* ------------------------------------------------------------------ */
/* Hub -> client                                                       */
/* ------------------------------------------------------------------ */

export interface ClientWelcomeMessage {
  type: "client.welcome";
  protocol: number;
  clientId: string;
  snapshot: RoomSnapshot;
}

export interface SnapshotMessage {
  type: "snapshot";
  snapshot: RoomSnapshot;
}

export interface JobAssignedMessage {
  type: "job.assigned";
  jobId: string;
  hostId: string;
  hostName: string;
  queueWaitMs: number;
}

export interface JobProgressMessage {
  type: "job.progress";
  jobId: string;
  progress: number;
  note?: string;
}

export interface JobResultMessage {
  type: "job.result";
  jobId: string;
  hostId: string;
  hostName: string;
  result: JobResultPayload;
  totalMs: number;
  queueWaitMs: number;
}

export interface JobErrorMessage {
  type: "job.error";
  jobId: string;
  code: string;
  message: string;
}

export interface JobCancelledMessage {
  type: "job.cancelled";
  jobId: string;
}

export interface HubErrorMessage {
  type: "error";
  code: string;
  message: string;
}

export type HubToClientMessage =
  | ClientWelcomeMessage
  | SnapshotMessage
  | JobAssignedMessage
  | JobProgressMessage
  | JobResultMessage
  | JobErrorMessage
  | JobCancelledMessage
  | HubErrorMessage;

/* ------------------------------------------------------------------ */
/* Agent <-> hub                                                       */
/* ------------------------------------------------------------------ */

export interface AgentHelloMessage {
  type: "agent.hello";
  protocol: number;
  room?: string;
  specs: HostSpecs;
  apps: AppId[];
  actions: KernelAction[];
}

export interface AgentHeartbeatMessage {
  type: "agent.heartbeat";
  load: HostLoad;
}

export interface PongMessage {
  type: "pong";
  t: number;
}

export interface AgentAcceptedMessage {
  type: "job.accepted";
  jobId: string;
}

export interface AgentProgressMessage {
  type: "job.progress";
  jobId: string;
  progress: number;
  note?: string;
}

export interface AgentResultMessage {
  type: "job.result";
  jobId: string;
  result: JobResultPayload;
}

export interface AgentErrorMessage {
  type: "job.error";
  jobId: string;
  code: string;
  message: string;
}

export type AgentToHubMessage =
  | AgentHelloMessage
  | AgentHeartbeatMessage
  | PongMessage
  | AgentAcceptedMessage
  | AgentProgressMessage
  | AgentResultMessage
  | AgentErrorMessage;

export interface AgentWelcomeMessage {
  type: "agent.welcome";
  protocol: number;
  hostId: string;
  heartbeatMs: number;
  hubVersion: string;
}

export interface JobRunMessage {
  type: "job.run";
  jobId: string;
  appId: AppId;
  action: KernelAction;
  payload: Record<string, unknown>;
  hasBinary: boolean;
  binaryBytes?: number;
  timeoutMs: number;
}

export interface HubJobCancelMessage {
  type: "job.cancel";
  jobId: string;
}

export interface HubPingMessage {
  type: "ping";
  t: number;
}

export type HubToAgentMessage =
  | AgentWelcomeMessage
  | JobRunMessage
  | HubJobCancelMessage
  | HubPingMessage;

/* ------------------------------------------------------------------ */
/* Binary framing                                                      */
/* ------------------------------------------------------------------ */

const BINARY_MAGIC = [0x41, 0x54, 0x4c, 0x53]; // "ATLS"
const BINARY_HEADER_OFFSET = 12;
const BINARY_MAX_HEADER = 2048;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface BinaryHeader {
  jobId: string;
  purpose: "input" | "output";
  bytes: number;
}

export interface DecodedBinaryFrame {
  header: BinaryHeader;
  body: Uint8Array;
}

export class AtlasProtocolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AtlasProtocolError";
  }
}

/** Build one binary frame: magic(4) | version(1) | reserved(3) | headerLen(4) | JSON header | body. */
export function encodeBinaryFrame(
  header: Pick<BinaryHeader, "jobId" | "purpose">,
  body: Uint8Array,
): Uint8Array {
  const fullHeader: BinaryHeader = {
    jobId: header.jobId,
    purpose: header.purpose,
    bytes: body.byteLength,
  };
  const headerBytes = textEncoder.encode(JSON.stringify(fullHeader));
  if (headerBytes.byteLength > BINARY_MAX_HEADER) {
    throw new AtlasProtocolError("FRAME_HEADER_TOO_LARGE", "Binary frame header is too large.");
  }
  const frame = new Uint8Array(BINARY_HEADER_OFFSET + headerBytes.byteLength + body.byteLength);
  frame.set(BINARY_MAGIC, 0);
  frame[4] = 1;
  new DataView(frame.buffer).setUint32(8, headerBytes.byteLength, true);
  frame.set(headerBytes, BINARY_HEADER_OFFSET);
  frame.set(body, BINARY_HEADER_OFFSET + headerBytes.byteLength);
  return frame;
}

/** Read a binary frame. The returned body is a view into the input, not a copy. */
export function decodeBinaryFrame(input: ArrayBuffer | ArrayBufferView): DecodedBinaryFrame {
  const bytes =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : null;
  if (!bytes) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame is not an ArrayBuffer or view.");
  }
  if (bytes.byteLength < BINARY_HEADER_OFFSET) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame is too short.");
  }
  for (let i = 0; i < BINARY_MAGIC.length; i++) {
    if (bytes[i] !== BINARY_MAGIC[i]) {
      throw new AtlasProtocolError("INVALID_FRAME", "Binary frame has a bad magic value.");
    }
  }
  if (bytes[4] !== 1) {
    throw new AtlasProtocolError("INVALID_FRAME", "Unsupported binary frame version.");
  }
  const headerLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    8,
    true,
  );
  if (headerLen === 0 || headerLen > BINARY_MAX_HEADER) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame header length is invalid.");
  }
  const bodyStart = BINARY_HEADER_OFFSET + headerLen;
  if (bodyStart > bytes.byteLength) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame header is truncated.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(bytes.subarray(BINARY_HEADER_OFFSET, bodyStart)));
  } catch {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame header is not valid JSON.");
  }
  if (!isRecord(parsed)) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame header must be an object.");
  }
  if (typeof parsed.jobId !== "string" || parsed.jobId.length === 0) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame is missing a job id.");
  }
  if (parsed.purpose !== "input" && parsed.purpose !== "output") {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame has an unknown purpose.");
  }
  const body = bytes.subarray(bodyStart);
  if (typeof parsed.bytes !== "number" || parsed.bytes !== body.byteLength) {
    throw new AtlasProtocolError("INVALID_FRAME", "Binary frame length does not match its header.");
  }
  return {
    header: { jobId: parsed.jobId, purpose: parsed.purpose, bytes: parsed.bytes },
    body,
  };
}

/* ------------------------------------------------------------------ */
/* Guards and small helpers                                            */
/* ------------------------------------------------------------------ */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAppId(value: unknown): value is AppId {
  return typeof value === "string" && (APP_IDS as readonly string[]).includes(value);
}

export function isKernelAction(value: unknown): value is KernelAction {
  return typeof value === "string" && (KERNEL_ACTIONS as readonly string[]).includes(value);
}

export function isImageEffect(value: unknown): value is ImageEffect {
  return typeof value === "string" && IMAGE_EFFECTS.some((effect) => effect.id === value);
}

export function isClientKind(value: unknown): value is ClientKind {
  return value === "phone" || value === "tablet" || value === "desktop";
}

export function actionMatchesApp(appId: AppId, action: KernelAction): boolean {
  return ACTION_SPECS[action].appId === appId;
}

export function hostSupports(
  host: Pick<HostView, "apps" | "actions">,
  appId: AppId,
  action: KernelAction,
): boolean {
  return host.apps.includes(appId) && host.actions.includes(action);
}

export function isValidHostSpecs(value: unknown): value is HostSpecs {
  if (!isRecord(value)) return false;
  return (
    typeof value.name === "string" &&
    value.name.length > 0 &&
    value.name.length <= 64 &&
    typeof value.platform === "string" &&
    typeof value.arch === "string" &&
    typeof value.cpuModel === "string" &&
    typeof value.cores === "number" &&
    Number.isFinite(value.cores) &&
    value.cores > 0 &&
    value.cores <= 1024 &&
    typeof value.threads === "number" &&
    Number.isFinite(value.threads) &&
    value.threads > 0 &&
    value.threads <= 2048 &&
    typeof value.memoryBytes === "number" &&
    Number.isFinite(value.memoryBytes) &&
    value.memoryBytes > 0 &&
    (value.gpu === undefined || typeof value.gpu === "string") &&
    typeof value.runtime === "string" &&
    typeof value.nodeVersion === "string" &&
    typeof value.maxJobs === "number" &&
    Number.isFinite(value.maxJobs) &&
    value.maxJobs >= 1 &&
    value.maxJobs <= 16
  );
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function newId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(36).slice(2, 10);
  return `${prefix}_${random}`;
}

export function shortCode(length = 6): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
