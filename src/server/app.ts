import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { LINK_GUIDE, LINK_PROBE_MAX_BYTES } from "../lan";
import { ATLAS_VERSION, PROTOCOL_VERSION } from "../protocol";
import { AtlasHub } from "./hub";

interface LoggerLike {
  log: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string) => void;
}

export interface CreateAtlasServerOptions {
  port?: number;
  host?: string;
  roomName?: string;
  roomCode?: string;
  /** Absolute path to the built web app. Use null to disable static file serving. */
  webDir?: string | null;
  logger?: LoggerLike | null;
}

export interface AtlasServer {
  hub: AtlasHub;
  httpServer: Server;
  wss: WebSocketServer;
  start: () => Promise<{ port: number; host: string }>;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function lanAddresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  return [...new Set(addresses)];
}

// The native app's WebView runs on http://localhost and calls the LAN hub by IP.
// Only read-only and link-probe routes answer cross-origin requests.
const CORS_ORIGIN = { "Access-Control-Allow-Origin": "*" };
let linkProbePayload: Buffer | null = null;

function probePayload(): Buffer {
  if (!linkProbePayload) linkProbePayload = randomBytes(LINK_GUIDE.probeBytes);
  return linkProbePayload;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...CORS_ORIGIN,
    ...extraHeaders,
  });
  res.end(payload);
}

function sendProbeOptions(res: ServerResponse): void {
  res.writeHead(204, {
    ...CORS_ORIGIN,
    "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    "Content-Length": "0",
  });
  res.end();
}

class ProbeUploadTooLarge extends Error {}

/** Count an upload without storing it. */
function countUpload(req: IncomingMessage, limit: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      action();
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      bytes += chunk.byteLength;
      if (bytes > limit) finish(() => reject(new ProbeUploadTooLarge("Upload is too large.")));
    });
    req.on("end", () => finish(() => resolve(bytes)));
    req.on("aborted", () => finish(() => reject(new Error("Upload aborted."))));
    req.on("error", (error) => finish(() => reject(error)));
  });
}

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  webDir: string,
  pathname: string,
): Promise<void> {
  let relative: string;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad path");
    return;
  }
  relative = relative.replace(/^\/+/, "") || "index.html";
  const root = path.resolve(webDir);
  let filePath = path.resolve(root, relative);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  let info = await stat(filePath).catch(() => null);
  if (info?.isDirectory()) {
    filePath = path.join(filePath, "index.html");
    info = await stat(filePath).catch(() => null);
  }
  if (!info) {
    // Single-page app fallback for routes without a file extension.
    if (!path.extname(relative)) {
      filePath = path.join(root, "index.html");
      info = await stat(filePath).catch(() => null);
    }
  }
  if (!info || !info.isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }

  const data = await readFile(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const isHashedAsset = relative.startsWith("assets/");
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
    "Content-Length": data.byteLength,
    "Cache-Control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
  });
  if (req.method === "HEAD") res.end();
  else res.end(data);
}

export function createAtlasServer(options: CreateAtlasServerOptions = {}): AtlasServer {
  const webDir =
    options.webDir === undefined
      ? fileURLToPath(new URL("../web", import.meta.url))
      : options.webDir;
  const hub = new AtlasHub({
    roomName: options.roomName,
    roomCode: options.roomCode,
    hubVersion: ATLAS_VERSION,
    logger: options.logger ?? null,
  });

  const httpServer = createServer((req, res) => {
    void handleRequest(req, res).catch((error) => {
      const message = error instanceof Error ? error.message : "Internal server error";
      if (!res.headersSent) sendJson(res, 500, { error: message });
      else res.end();
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://atlas.local");
    const pathname = url.pathname;

    if (pathname === "/api/health") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      sendJson(res, 200, {
        ok: true,
        service: "atlas-hub",
        version: ATLAS_VERSION,
        protocol: PROTOCOL_VERSION,
        hosts: hub.getSnapshot().hosts.length,
        clients: hub.getSnapshot().clients.length,
        uptimeSec: Math.round(process.uptime()),
      });
      return;
    }

    if (pathname === "/api/info") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method not allowed" });
        return;
      }
      const address = httpServer.address();
      const port = typeof address === "object" && address ? address.port : (options.port ?? 3000);
      sendJson(res, 200, {
        ...hub.getInfo(),
        room: { name: hub.room.name, code: hub.room.code },
        lanUrls: lanAddresses().map((ip) => `http://${ip}:${port}`),
        serverTime: Date.now(),
      });
      return;
    }

    if (pathname === "/api/link-probe") {
      if (req.method === "OPTIONS") {
        sendProbeOptions(res);
        return;
      }
      if (req.method === "GET" || req.method === "HEAD") {
        const payload = probePayload();
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": payload.byteLength,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          ...CORS_ORIGIN,
        });
        if (req.method === "HEAD") res.end();
        else res.end(payload);
        return;
      }
      if (req.method === "POST") {
        const declared = Number(req.headers["content-length"]);
        if (Number.isFinite(declared) && declared > LINK_PROBE_MAX_BYTES) {
          sendJson(res, 413, { error: "Upload is larger than 8 MB." });
          req.resume();
          return;
        }
        try {
          const bytes = await countUpload(req, LINK_PROBE_MAX_BYTES);
          sendJson(res, 200, { ok: true, bytes });
        } catch (error) {
          if (error instanceof ProbeUploadTooLarge) {
            sendJson(res, 413, { error: "Upload is larger than 8 MB." });
          } else {
            sendJson(res, 400, { error: "Upload failed." });
          }
        }
        return;
      }
      sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET, HEAD, POST, OPTIONS" });
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Unknown API route" });
      return;
    }

    if ((req.method === "GET" || req.method === "HEAD") && webDir) {
      await serveStatic(req, res, webDir, pathname);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }

  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    maxPayload: 56 * 1024 * 1024,
    perMessageDeflate: false,
  });
  hub.attach(wss);

  async function start(): Promise<{ port: number; host: string }> {
    const port = options.port ?? 3000;
    const host = options.host ?? "0.0.0.0";
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer.off("error", onError);
        resolve();
      };
      httpServer.once("error", onError);
      httpServer.once("listening", onListening);
      httpServer.listen(port, host);
    });
    const address = httpServer.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    return { port: actualPort, host };
  }

  async function close(): Promise<void> {
    hub.close();
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // The socket is already closed.
      }
    }
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    });
  }

  return { hub, httpServer, wss, start, close };
}
