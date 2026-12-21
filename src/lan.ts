/**
 * LAN helpers shared by the hub, the SDK and the web/native UI.
 * These functions are pure so they run in Node and in the browser.
 */
import { isRecord } from "./protocol";

export const DEFAULT_HUB_PORT = 3000;

/** Link speed guidance for the current Pixel Lab photo pipeline. */
export const LINK_GUIDE = {
  /** Measured throughput (Mbps) needed for smooth photo jobs. */
  minMbps: 50,
  /** Target throughput for full-size photos and quick repeat runs. */
  recommendedMbps: 100,
  /** Below this, photo jobs feel slow. */
  workableMbps: 20,
  /** Bytes sent in each direction by the link check. */
  probeBytes: 2 * 1024 * 1024,
  /** Largest edge Pixel Lab sends from this device. */
  maxPhotoEdge: 1280,
  /** Raw RGBA bytes for a worst-case square photo, both directions. */
  maxPhotoRoundTripBytes: 1280 * 1280 * 4 * 2,
} as const;

/** Largest upload the hub accepts on /api/link-probe. */
export const LINK_PROBE_MAX_BYTES = 8 * 1024 * 1024;

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;

export interface HubConfig {
  url: string;
  room?: string;
}

export type LinkGrade = "smooth" | "ready" | "slow" | "poor";
export type LinkTone = "good" | "ok" | "warn" | "bad";

export interface LinkMeasurement {
  latencyMs: number;
  downloadMbps: number;
  uploadMbps: number;
}

export interface LinkAssessment {
  grade: LinkGrade;
  label: string;
  tone: LinkTone;
  usableMbps: number;
  photoRoundTripSec: number;
  summary: string;
  advice: string;
}

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.startsWith("[") ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Turn what a person types (or pastes) into a hub origin.
 * Bare addresses get http:// and, for LAN hosts, the default port 3000.
 */
export function normalizeHubUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Enter the hub address.");
  if (/\s/.test(trimmed)) throw new Error("The hub address must not contain spaces.");
  if (trimmed.length > 512) throw new Error("The hub address is too long.");

  const hadScheme = SCHEME_RE.test(trimmed);
  let url: URL;
  try {
    url = new URL(hadScheme ? trimmed : `http://${trimmed}`);
  } catch {
    throw new Error("That hub address is not valid. Use a form like 192.168.1.20:3000.");
  }
  if (url.protocol === "ws:") url.protocol = "http:";
  else if (url.protocol === "wss:") url.protocol = "https:";
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Use an http:// or https:// hub address.");
  }
  if (!url.hostname) throw new Error("The hub address needs a host name or IP address.");
  if (url.username || url.password) {
    throw new Error("Do not put a user name or password in the hub address.");
  }

  // URL drops ":80" from http URLs, so check the typed authority for an explicit port.
  const authority = trimmed
    .slice(hadScheme ? trimmed.indexOf("://") + 3 : 0)
    .split(/[/?#]/)[0] ?? "";
  const hasExplicitPort = /:\d+$/.test(authority);
  if (!hasExplicitPort && (!hadScheme || (url.protocol === "http:" && isLocalHostname(url.hostname)))) {
    url.port = String(DEFAULT_HUB_PORT);
  }
  return url.origin;
}

/** WebSocket URL for a hub, for example ws://192.168.1.20:3000/ws. */
export function hubSocketUrl(hubUrl: string): string {
  const url = new URL(normalizeHubUrl(hubUrl));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  return url.toString();
}

export function normalizeRoomCode(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

/** Validate a stored or linked hub configuration. Returns null when it is not usable. */
export function parseHubConfig(value: unknown): HubConfig | null {
  if (!isRecord(value) || typeof value.url !== "string") return null;
  try {
    const url = normalizeHubUrl(value.url);
    const room = typeof value.room === "string" ? normalizeRoomCode(value.room) : "";
    return { url, ...(room ? { room } : {}) };
  } catch {
    return null;
  }
}

/** Transfer time in seconds for a worst-case 1280 x 1280 raw RGBA photo (both directions by default). */
export function photoTransferSeconds(mbps: number, roundTrip = true): number {
  const bytes = LINK_GUIDE.maxPhotoRoundTripBytes * (roundTrip ? 1 : 0.5);
  const safeMbps = Number.isFinite(mbps) ? Math.max(mbps, 0.01) : 0.01;
  return (bytes * 8) / (safeMbps * 1_000_000);
}

export function formatMbps(mbps: number): string {
  if (!Number.isFinite(mbps) || mbps < 0) return "—";
  if (mbps >= 100) return Math.round(mbps).toLocaleString("en-US");
  if (mbps >= 10) return mbps.toFixed(1);
  return mbps.toFixed(2);
}

function describeSeconds(seconds: number): string {
  if (!Number.isFinite(seconds)) return "a very long time";
  if (seconds >= 100) return "over 100 s";
  if (seconds >= 10) return `about ${Math.round(seconds)} s`;
  return `about ${seconds.toFixed(1)} s`;
}

/** Grade a link check. The slower direction counts, because photo data goes both ways. */
export function assessLink(measurement: LinkMeasurement): LinkAssessment {
  const download = Number.isFinite(measurement.downloadMbps)
    ? Math.max(0, measurement.downloadMbps)
    : 0;
  const upload = Number.isFinite(measurement.uploadMbps)
    ? Math.max(0, measurement.uploadMbps)
    : 0;
  const usableMbps = Math.min(download, upload);
  const photoRoundTripSec = photoTransferSeconds(usableMbps);
  const trip = describeSeconds(photoRoundTripSec);

  if (usableMbps >= LINK_GUIDE.recommendedMbps) {
    return {
      grade: "smooth",
      label: "Smooth",
      tone: "good",
      usableMbps,
      photoRoundTripSec,
      summary: `A full 1280 px square photo needs ${trip} of transfer round trip. This link is fast enough for repeat runs.`,
      advice: "Keep the phone on 5 GHz or 6 GHz Wi-Fi. Put the hub and host on Ethernet when you can.",
    };
  }
  if (usableMbps >= LINK_GUIDE.minMbps) {
    return {
      grade: "ready",
      label: "Ready",
      tone: "ok",
      usableMbps,
      photoRoundTripSec,
      summary: `Meets the 50 Mbps minimum. A full 1280 px square photo needs ${trip} of transfer round trip.`,
      advice: "For faster repeat runs, aim for 100 Mbps or more on 5 GHz Wi-Fi.",
    };
  }
  if (usableMbps >= LINK_GUIDE.workableMbps) {
    return {
      grade: "slow",
      label: "Slow",
      tone: "warn",
      usableMbps,
      photoRoundTripSec,
      summary: `Below the 50 Mbps minimum. A full 1280 px square photo needs ${trip} of transfer round trip.`,
      advice:
        "Photo jobs will pause for a few seconds. Use 5 GHz Wi-Fi, move closer to the router, or connect the computer by Ethernet. Prime Sprint still works.",
    };
  }
  return {
    grade: "poor",
    label: "Too slow",
    tone: "bad",
    usableMbps,
    photoRoundTripSec,
    summary: `Too slow for photo jobs. A full 1280 px square photo needs ${trip} of transfer round trip.`,
    advice:
      "Photo jobs will stall. Join the 5 GHz Wi-Fi band or move closer to the router. Prime Sprint still works because it sends tiny messages.",
  };
}
