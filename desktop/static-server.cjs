"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

/**
 * Fixed loopback port. A stable origin keeps the saved hub in localStorage
 * across launches. The single-instance lock stops two Atlas windows from
 * asking for the same port. If another program has the port, start with 0 and
 * let the OS pick a free one for this session.
 */
const DEFAULT_PORT = 51823;

const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function createHandler(webDir) {
  const root = path.resolve(webDir);

  return (request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" });
      response.end();
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
      response.writeHead(400);
      response.end("Bad request");
      return;
    }
    if (pathname === "/") pathname = "/index.html";

    const target = path.resolve(root, `.${pathname}`);
    if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
      response.writeHead(403);
      response.end("Forbidden");
      return;
    }

    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    if (!stat.isFile()) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }

    response.writeHead(200, {
      "Cache-Control": "no-cache",
      "Content-Length": stat.size,
      "Content-Type": MIME_TYPES[path.extname(target).toLowerCase()] ?? "application/octet-stream",
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    fs.createReadStream(target).pipe(response);
  };
}

/** Serve the built web UI on 127.0.0.1 only. */
function startStaticServer({ webDir, port = DEFAULT_PORT, host = "127.0.0.1" } = {}) {
  const server = http.createServer(createHandler(webDir));
  let usingFallback = false;

  return new Promise((resolve, reject) => {
    const listen = (nextPort) => {
      server.listen(nextPort, host);
    };

    const onError = (error) => {
      if (!usingFallback && error.code === "EADDRINUSE" && port !== 0) {
        usingFallback = true;
        listen(0);
        return;
      }
      reject(error);
    };

    server.on("error", onError);
    server.once("listening", () => {
      server.removeListener("error", onError);
      server.on("error", (error) => {
        console.error("Atlas local server error:", error);
      });
      resolve(server);
    });
    listen(port);
  });
}

module.exports = { DEFAULT_PORT, createHandler, startStaticServer };
