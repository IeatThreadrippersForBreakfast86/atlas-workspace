import os from "node:os";
import { ATLAS_VERSION, PROTOCOL_VERSION, shortCode } from "../protocol";
import { createAtlasServer } from "./app";

interface CliOptions {
  port: number;
  host: string;
  roomName: string;
  roomCode: string;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    port: Number(process.env.PORT ?? process.env.ATLAS_PORT ?? 3000),
    host: process.env.ATLAS_HOST ?? "0.0.0.0",
    roomName: process.env.ATLAS_ROOM_NAME ?? "Home Atlas",
    roomCode: (process.env.ATLAS_ROOM ?? "").toUpperCase() || shortCode(6),
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--port" || arg === "-p") options.port = Number(next());
    else if (arg === "--host") options.host = next() ?? options.host;
    else if (arg === "--name") options.roomName = next() ?? options.roomName;
    else if (arg === "--room" || arg === "--room-code") options.roomCode = (next() ?? "").toUpperCase();
    else if (arg === "--help" || arg === "-h") options.help = true;
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) options.port = 3000;
  options.roomCode = options.roomCode.replace(/[^A-Z0-9]/g, "").slice(0, 12) || shortCode(6);
  return options;
}

function lanAddresses(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) addresses.push(entry.address);
    }
  }
  return [...new Set(addresses)];
}

function printHelp(): void {
  console.log(`Atlas hub v${ATLAS_VERSION}

Usage:
  npm run hub -- [options]

Options:
  -p, --port <port>     Port to listen on (default: 3000, or PORT)
      --host <host>     Interface to bind (default: 0.0.0.0)
      --name <name>     Workspace name (default: Home Atlas)
      --room <code>     Fixed room code (default: random, or ATLAS_ROOM)
  -h, --help            Show this help

Open the printed Local or Network URL in a browser. Run the agent on a
computer to give that browser a compute host:
  npm run agent -- --hub http://<this-computer>:3000
`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const atlas = createAtlasServer({
    port: options.port,
    host: options.host,
    roomName: options.roomName,
    roomCode: options.roomCode,
    logger: console,
  });

  let address: { port: number; host: string };
  try {
    address = await atlas.start();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      console.error(`Port ${options.port} is already in use. Stop the other hub or pass --port <other>.`);
    } else {
      console.error("Atlas hub could not start:", error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
    return;
  }

  const ips = lanAddresses();
  const port = address.port;
  const lines = [
    "",
    `  ATLAS hub v${ATLAS_VERSION}  ·  protocol ${PROTOCOL_VERSION}`,
    `  Room: ${options.roomName} (${options.roomCode})`,
    "",
    `  Local workspace   http://localhost:${port}`,
  ];
  if (ips.length > 0) {
    lines.push(`  Network workspace http://${ips[0]}:${port}/?room=${options.roomCode}`);
    lines.push(`  Invite link       http://${ips[0]}:${port}/?room=${options.roomCode}`);
    lines.push("");
    lines.push("  Add a compute host on another computer:");
    lines.push(`    npm run agent -- --hub http://${ips[0]}:${port} --room ${options.roomCode}`);
  } else {
    lines.push("");
    lines.push("  Add a compute host:");
    lines.push(`    npm run agent -- --hub http://localhost:${port} --room ${options.roomCode}`);
  }
  lines.push("", "  Press Ctrl+C to stop.", "");
  console.log(lines.join("\n"));

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    console.log("\nStopping Atlas hub…");
    await atlas.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
