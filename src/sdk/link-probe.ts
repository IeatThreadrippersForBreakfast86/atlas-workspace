import { LINK_GUIDE, type LinkMeasurement } from "../lan";

export const LINK_PROBE_BYTES = LINK_GUIDE.probeBytes;

export type LinkProbeStage = "latency" | "download" | "upload";

export interface LinkProbeProgress {
  stage: LinkProbeStage;
  note: string;
}

export interface LinkSample extends LinkMeasurement {
  bytes: number;
  downloadMs: number;
  uploadMs: number;
  checkedAt: number;
}

export interface MeasureHubLinkOptions {
  /** Time limit for each stage: latency, download and upload. */
  timeoutMs?: number;
  onProgress?: (progress: LinkProbeProgress) => void;
}

export class LinkProbeError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LinkProbeError";
  }
}

function withTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return run(controller.signal)
    .catch((error: unknown) => {
      if (error instanceof LinkProbeError) throw error;
      if (controller.signal.aborted) {
        throw new LinkProbeError(
          "TIMEOUT",
          "The link check timed out. Move closer to the hub or use a faster Wi-Fi link.",
        );
      }
      throw new LinkProbeError(
        "HUB_UNREACHABLE",
        "Could not reach the hub. Check that it is on and on the same Wi-Fi network.",
      );
    })
    .finally(() => clearTimeout(timer));
}

/** Incompressible bytes so the probe measures the link, not a compression shortcut. */
function makeProbeBody(bytes: number): Uint8Array<ArrayBuffer> {
  const body = new Uint8Array(bytes);
  let state = 0x1234567;
  for (let i = 0; i < bytes; i += 4) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    body[i] = state & 0xff;
    if (i + 1 < bytes) body[i + 1] = (state >>> 8) & 0xff;
    if (i + 2 < bytes) body[i + 2] = (state >>> 16) & 0xff;
    if (i + 3 < bytes) body[i + 3] = (state >>> 24) & 0xff;
  }
  return body;
}

function toMbps(bytes: number, ms: number): number {
  if (!(bytes > 0) || !(ms > 0)) return 0;
  return (bytes * 8) / (ms / 1000) / 1_000_000;
}

async function pingHealth(base: string, timeoutMs: number): Promise<number> {
  const startedAt = performance.now();
  await withTimeout(timeoutMs, async (signal) => {
    const response = await fetch(`${base}/api/health?probe=${Date.now()}`, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      throw new LinkProbeError("HUB_ERROR", `The hub answered with HTTP ${response.status}.`);
    }
    const body = (await response.json().catch(() => null)) as { service?: unknown } | null;
    if (!body || body.service !== "atlas-hub") {
      throw new LinkProbeError("NOT_ATLAS", "That address answered, but it is not an Atlas hub.");
    }
  });
  return Math.max(0, performance.now() - startedAt);
}

/**
 * Measure the path from this screen to the hub: reply time, download speed and upload speed.
 * Each direction moves 4 MiB (8 MiB total), which measures a 100 Mbps LAN link well.
 * The link is graded on the slower direction.
 */
export async function measureHubLink(
  hubUrl: string,
  options: MeasureHubLinkOptions = {},
): Promise<LinkSample> {
  const base = hubUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) {
    throw new LinkProbeError("BAD_URL", "The hub address must start with http:// or https://.");
  }
  const timeoutMs = Math.max(1000, Math.min(30_000, options.timeoutMs ?? 10_000));
  const bytes = LINK_PROBE_BYTES;

  options.onProgress?.({ stage: "latency", note: "Checking reply time…" });
  const pings: number[] = [];
  for (let i = 0; i < 3; i++) {
    pings.push(await pingHealth(base, timeoutMs));
  }
  const latencyMs = Math.min(...pings);

  options.onProgress?.({ stage: "download", note: "Testing download from the hub…" });
  const downloadStart = performance.now();
  const received = await withTimeout(timeoutMs, async (signal) => {
    const response = await fetch(`${base}/api/link-probe?cache=${Date.now()}`, {
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      throw new LinkProbeError("HUB_ERROR", `The hub answered with HTTP ${response.status}.`);
    }
    if (!response.body) {
      return (await response.arrayBuffer()).byteLength;
    }
    const reader = response.body.getReader();
    let total = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value) total += chunk.value.byteLength;
    }
    return total;
  });
  const downloadMs = Math.max(0.001, performance.now() - downloadStart);
  if (received <= 0) {
    throw new LinkProbeError("EMPTY_PROBE", "The hub sent an empty link check.");
  }
  const downloadMbps = toMbps(received, downloadMs);

  options.onProgress?.({ stage: "upload", note: "Testing upload to the hub…" });
  const body = makeProbeBody(bytes);
  const uploadStart = performance.now();
  const accepted = await withTimeout(timeoutMs, async (signal) => {
    const response = await fetch(`${base}/api/link-probe`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      throw new LinkProbeError("HUB_ERROR", `The hub answered with HTTP ${response.status}.`);
    }
    const result = (await response.json().catch(() => null)) as { bytes?: unknown } | null;
    return typeof result?.bytes === "number" ? result.bytes : 0;
  });
  const uploadMs = Math.max(0.001, performance.now() - uploadStart);
  if (accepted !== bytes) {
    throw new LinkProbeError(
      "SHORT_UPLOAD",
      "The hub did not confirm the whole link check upload. Try again.",
    );
  }
  const uploadMbps = toMbps(accepted, uploadMs);

  return {
    bytes,
    latencyMs,
    downloadMbps,
    uploadMbps,
    downloadMs,
    uploadMs,
    checkedAt: Date.now(),
  };
}
