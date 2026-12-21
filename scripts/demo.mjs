#!/usr/bin/env node
/**
 * Start a complete local Atlas workspace: one hub and one host agent on this
 * computer. Open the printed Local URL (or the Network URL from a phone on the
 * same Wi-Fi) to use the wrapped apps.
 *
 * Usage: npm run demo -- [--port 3000] [--name "Studio PC"] [--room CODE]
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);

let port = Number(process.env.PORT ?? process.env.ATLAS_PORT ?? 3000);
let room = (process.env.ATLAS_ROOM ?? "").toUpperCase();
let name = (process.env.ATLAS_HOST_NAME ?? os.hostname().replace(/\.local$/i, "")).slice(0, 48) || "This computer";
let help = false;

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  const next = () => argv[++i];
  if (arg === "--port" || arg === "-p") port = Number(next());
  else if (arg === "--room" || arg === "-r") room = (next() ?? "").toUpperCase();
  else if (arg === "--name" || arg === "-n") name = (next() ?? name).slice(0, 48);
  else if (arg === "--help" || arg === "-h") help = true;
  else {
    console.error(`Unknown option: ${arg}\nRun "npm run demo -- --help" for usage.`);
    process.exit(1);
  }
}

if (help) {
  console.log(`Atlas demo runner

Usage:
  npm run demo -- [options]

Options:
  -p, --port <port>    Port for the hub (default: 3000, or PORT)
  -r, --room <code>    Fixed room code (default: random, or ATLAS_ROOM)
  -n, --name <name>    Name for this computer's host agent (default: hostname)
  -h, --help           Show this help

Starts one hub and one host agent in this terminal. Press Ctrl+C to stop both.
Run "npm run build" first if you changed the source.`);
  process.exit(0);
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Port must be an integer from 1 to 65535.");
  process.exit(1);
}

room = room.replace(/[^A-Z0-9]/g, "").slice(0, 12);

const required = ["dist/server/index.js", "dist/agent/index.js", "dist/agent/worker.js"];
const missing = required.filter((file) => !existsSync(path.join(root, file)));
if (missing.length > 0) {
  console.error(`Atlas is not built yet (missing ${missing.join(", ")}).\nRun "npm run build" first.`);
  process.exit(1);
}

let hub = null;
let agent = null;
let stopping = false;
let hubExited = false;

function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of [agent, hub]) {
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {
        // The child is already gone.
      }
    }
  }
  // Let both children close their sockets and sockets exit. Fall back to a hard exit.
  const timer = setTimeout(() => process.exit(exitCode), 1500);
  timer.unref();
  const check = setInterval(() => {
    const hubRunning = hub && hub.exitCode === null && hub.signalCode === null;
    const agentRunning = agent && agent.exitCode === null && agent.signalCode === null;
    if (!hubRunning && !agentRunning) {
      clearInterval(check);
      clearTimeout(timer);
      process.exit(exitCode);
    }
  }, 40);
  check.unref();
}

const hubArgs = [path.join(root, "dist/server/index.js"), "--port", String(port)];
if (room) hubArgs.push("--room", room);

hub = spawn(process.execPath, hubArgs, { cwd: root, stdio: "inherit" });
hub.on("exit", (code, signal) => {
  hubExited = true;
  if (stopping) return;
  console.error(`Hub stopped before the demo finished (${signal ?? `exit ${code}`}).`);
  stop(code && code > 0 ? code : 1);
});
hub.on("error", (error) => {
  console.error(`Could not start the hub: ${error.message}`);
  stop(1);
});

async function waitForHub() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (hubExited) throw new Error("The hub exited while starting.");
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
        signal: AbortSignal.timeout(600),
      });
      if (response.ok) return;
    } catch {
      // The hub is still binding its port.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`The hub did not answer on port ${port} within 10 seconds.`);
}

try {
  await waitForHub();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  stop(1);
  await new Promise((resolve) => setTimeout(resolve, 600));
  process.exit(1);
}

if (!stopping) {
  const agentArgs = [
    path.join(root, "dist/agent/index.js"),
    "--hub",
    `http://127.0.0.1:${port}`,
    "--name",
    name,
  ];
  if (room) agentArgs.push("--room", room);
  agent = spawn(process.execPath, agentArgs, { cwd: root, stdio: "inherit" });
  agent.on("exit", (code, signal) => {
    if (stopping) return;
    console.error(`Host agent stopped (${signal ?? `exit ${code}`}).`);
    stop(code && code > 0 ? code : 1);
  });
  agent.on("error", (error) => {
    console.error(`Could not start the host agent: ${error.message}`);
    stop(1);
  });
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
