#!/usr/bin/env node
/**
 * Build the Electron desktop app for Windows or Linux.
 *
 * Uses a moderate 7-Zip level so the portable exe and AppImage build on
 * machines with 4 GB of RAM. The package has no Node modules at runtime, so
 * the packaged app is only the shell and the bundled web UI.
 *
 * Usage: node scripts/build-desktop.mjs <windows|linux>
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = process.argv[2];

const targets = {
  windows: ["--win", "portable", "--x64", "--publish", "never"],
  linux: ["--linux", "AppImage", "deb", "--x64", "--publish", "never"],
};

if (!target || !(target in targets)) {
  console.error("Usage: node scripts/build-desktop.mjs <windows|linux>");
  process.exit(2);
}

const cli = path.join(root, "node_modules", "electron-builder", "cli.js");
if (!existsSync(cli)) {
  console.error("electron-builder is not installed. Run npm install first.");
  process.exit(1);
}
if (!existsSync(path.join(root, "dist", "web", "index.html"))) {
  console.error("dist/web is missing. Run npm run build:web first.");
  process.exit(1);
}

const env = {
  ...process.env,
  ELECTRON_BUILDER_COMPRESSION_LEVEL: process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ?? "6",
};

const child = spawn(process.execPath, [cli, ...targets[target]], {
  cwd: root,
  env,
  stdio: "inherit",
});

child.on("error", (error) => {
  console.error(`Could not start electron-builder: ${error.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`electron-builder stopped by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
