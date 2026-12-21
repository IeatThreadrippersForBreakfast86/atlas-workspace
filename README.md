# Atlas

**A local computing workspace.** Atlas wraps an app so the screen in your hand keeps the display, touch input and UI, while a nearby computer supplies the compute.

Open an Atlas app on a phone. The phone decodes the photo (or draws the chart, or takes the input) and renders the interface. The heavy task goes over the local network to a host agent on a computer in the same room. The host runs it in a worker thread and sends the result back. If no computer is online, the wrapped app can fall back to a small worker on the phone.

No cloud account, no build step for the user on the phone, and no photo upload to a server on the internet.

**Static preview:** <https://ieatthreadrippersforbreakfast86.github.io/atlas-workspace/> hosts the web UI on GitHub Pages. GitHub Pages cannot run the Node hub, so that page runs the apps on the device and shows no hosts. Run the workspace from this repository to use host jobs.

## What is in this repository

- **Hub** (`src/server`): one small Node server for the room. It serves the web UI, accepts WebSocket connections, tracks screens and hosts, picks a host for each job, and relays JSON control messages and binary data frames.
- **Host agent** (`src/agent`): a Node CLI for a computer. It reports the CPU, threads, memory and GPU to the hub, receives jobs and runs each one in a fresh worker thread.
- **Kernels** (`src/kernels`): pure compute code shared by the Node worker and the browser worker. This repository ships `image.effect` (three photo looks) and `compute.primes` (a prime-count sieve).
- **App SDK** (`src/sdk`): `AtlasClient`, `AtlasRuntime`, `defineAtlasApp`. Wrapped apps call `runtime.wrap(app).run(task, options)` and get back the result plus which runner did the work, compute time, handoff time and the job id.
- **Web workspace** (`web`): a React dashboard plus two wrapped demo apps:
  - **Pixel Lab** (`image.effect`): the photo stays on the screen; raw RGBA pixels go to the host in one binary frame. It returns the finished pixels with a before/after compare slider and a Save PNG button.
  - **Prime Sprint** (`compute.primes`): races the host against an on-device browser worker with the same kernel. Both runners return the same prime count and checksum, so the timing comparison is easy to trust.

```
 phone / tablet / browser                    local network                     computer
┌──────────────────────────┐            ┌──────────────────────┐          ┌──────────────────────────┐
│  Wrapped app (UI, input, │  JSON +    │        Atlas hub     │  JSON +  │    Atlas agent           │
│  canvas, file picker)    │  binary    │  presence, scheduler │  binary  │  worker thread per job   │
│  AtlasClient + Runtime   │◄──────────►│  routing, snapshots  │◄────────►│  shared kernel code      │
│  optional local worker   │    WS      │  serves web UI       │    WS    │  CPU / RAM / GPU specs   │
└──────────────────────────┘            └──────────────────────┘          └──────────────────────────┘
```

## Quickstart

Requires **Node.js 22 or newer**.

```bash
npm install
npm run build
```

### Run the whole demo on one computer

```bash
npm run demo
```

This starts a hub and a host agent in one terminal. Open the printed **Local workspace** URL. To use a phone as the screen, open the printed **Network workspace** link on a phone that is on the same Wi-Fi. Press `Ctrl+C` to stop both processes. `npm run dev` builds and then runs the same demo.

### Run the pieces on separate devices

On the computer that will host the hub (or any always-on machine on the LAN):

```bash
npm run hub -- --name "Home Atlas"
```

The hub prints its Local URL, Network URL, invite link and a 6-character room code. The room code is random unless you pass `--room CODE`.

On the computer that lends its processor:

```bash
npm run agent -- --hub http://<hub-address>:3000 --name "Studio PC"
```

On the phone, open `http://<hub-address>:3000/?room=<ROOM>` on the same Wi-Fi. The agent joins the hub's home room by default. Pass `--room <ROOM>` only when you want to require the code explicitly.

The same commands also work from the invite dialog inside the web UI: it fills in the current hub URL and room code for you. A computer that only runs the agent still needs this repository (`npm install && npm run build`), then the shown `npm run agent -- ...` line.

### GitHub Pages preview

The web UI is published at <https://ieatthreadrippersforbreakfast86.github.io/atlas-workspace/>.

GitHub Pages serves static files only. It cannot run the Node hub, and an HTTPS page cannot open a plain `ws://` WebSocket to a LAN hub. So the Pages build (`npm run build:pages`) starts in a static preview mode:

- It shows a local workspace with no hosts and a banner that says it is a static preview.
- Pixel Lab and Prime Sprint run in browser workers on the device.
- The Network page explains how to run the full workspace from this repository.

`.github/workflows/pages.yml` builds `dist/web` with `vite build --mode pages` and deploys it with `actions/deploy-pages`. The hub build (`npm run build`) is unchanged and serves the same UI at the site root.

### Options

| Process | Options | Environment |
| --- | --- | --- |
| `npm run hub` | `--port`, `--host`, `--name <workspace>`, `--room <code>` | `PORT`, `ATLAS_PORT`, `ATLAS_HOST`, `ATLAS_ROOM_NAME`, `ATLAS_ROOM` |
| `npm run agent` | `--hub <url>`, `--room <code>`, `--name <name>`, `--gpu <label>`, `--max-jobs <n>` | `ATLAS_HUB`, `ATLAS_ROOM`, `ATLAS_HOST_NAME`, `ATLAS_GPU` |
| `npm run demo` | `--port`, `--room`, `--name <host name>` | same as above |

The hub exposes two read-only endpoints: `GET /api/health` and `GET /api/info`. The info endpoint includes `lanUrls`, the LAN addresses of the hub. When the dashboard is opened on `localhost`, the invite dialog and Network page use the first LAN URL for the phone link and the agent command so another device can reach the hub.

## Build an app

An Atlas app is a normal web interface plus one or more declared compute tasks. Declare the task, wrap it, run it.

```ts
import { AtlasClient, AtlasRuntime, defineAtlasApp } from "./src/sdk";

const primeApp = defineAtlasApp({
  id: "compute-lab",
  name: "Prime Sprint",
  tasks: {
    count: {
      action: "compute.primes",
      // Optional. Runs when no host is free, or when prefer is "local".
      local: async (payload, _binary, ctx) => {
        const result = await runInBrowserWorker("compute.primes", payload, ctx.onProgress);
        return result;
      },
    },
  },
});

const client = new AtlasClient({
  url: `ws://${location.host}/ws`,
  room: new URLSearchParams(location.search).get("room") ?? undefined,
  client: { name: "My phone", kind: "phone" },
});
client.connect();

const runtime = new AtlasRuntime(client);
const primeSprint = runtime.wrap(primeApp);

const result = await primeSprint.run("count", {
  payload: { limit: 15_000_000 },
  prefer: "auto", // "auto" | "host" | "local"
  onAssigned: ({ hostName, host }) => console.log("host:", hostName, host?.threads, host?.gpu),
  onProgress: (fraction, note) => console.log(fraction, note),
  onFallback: (reason) => console.log("local fallback:", reason.code),
});

console.log(result.ranOn);      // "host" | "local"
console.log(result.output);     // kernel output, for example { count, lastPrime, checksum }
console.log(result.computeMs);  // pure kernel time
console.log(result.transportMs);// queue-free time outside the kernel (handoff)
console.log(result.totalMs);    // start to finished result
console.log(result.host);       // { id, name, latencyMs, specs } when ranOn === "host"

// Ask which hosts can run this task and read their full hardware specs up front.
console.log(runtime.hostsFor(primeApp, "count")[0]?.threads, runtime.hostsFor(primeApp, "count")[0]?.gpu);
```

`result.host.specs` and `onAssigned`'s `host` carry the computer's hardware description: CPU model, cores, threads, memory, GPU (when the agent could detect one), runtime, job slots and the platform. The hub still decides placement; `runtime.hostsFor` returns compatible online hosts with full hosts sorted last.

For binary work such as images, pass `binary: Uint8Array` and read `result.binary` back. The SDK sends the bytes in one binary frame on the same WebSocket, and waits for both the result header and the matching output frame. If the job is queued, the hub holds that input frame and forwards it when a host slot frees up.

`prefer: "auto"` uses a compatible host and falls back to the local runner when no host is online or a transient host error occurs (`NO_HOST`, `HOST_DISCONNECTED`, `TIMEOUT`, `KERNEL_ERROR`, and similar). When every compatible host is at capacity, the hub queues the job in order instead of rejecting it; `queueWaitMs` records that wait. If the last compatible host goes offline while the job waits, the hub fails it with `NO_HOST` and auto mode falls back to the local runner. `prefer: "host"` never falls back. `prefer: "local"` never leaves the device.

The SDK source lives in [`src/sdk/index.ts`](src/sdk/index.ts). The dashboard imports it directly. It is not published as a separate npm package yet.

**Scope of wrapping today:** apps are added in-tree. App ids and kernel actions are closed unions in `src/protocol.ts` (`APP_IDS`, `KERNEL_ACTIONS`), and the dashboard has explicit views for Pixel Lab and Prime Sprint. The SDK handles transport, host selection, queueing, binary framing, progress and local fallback for any declared task, but it is not a third-party plugin loader yet.

### Add a new compute kernel

1. Add the action name to `KERNEL_ACTIONS` and its app/size limits to `ACTION_SPECS` in [`src/protocol.ts`](src/protocol.ts).
2. Add a function in [`src/kernels`](src/kernels) that returns `{ output, binary?, summary, metrics }` and call it from `runKernel`.
3. Add the app and action to `APP_IDS` / `KERNEL_ACTIONS` and `ATLAS_APPS` in `src/protocol.ts`, then wire the UI: app definition in `web/lib/atlas-context.tsx`, route and view in `web/lib/router.ts`, `web/App.tsx`, sidebar and apps list, and a lab component. The agent advertises every action in `KERNEL_ACTIONS`, so it needs no code change.

The hub scheduler, binary relay, queue, agent runner and `AtlasRuntime` need no changes. Both the Node worker and the browser worker call the same `runKernel` entry point, so local results match host results.

## How a job moves

1. The browser opens one WebSocket to `/ws` and sends `client.hello` with its name, kind and optional room code. The hub replies with `client.welcome` and a full `RoomSnapshot`.
2. A host agent sends `agent.hello` with its hardware description and supported apps/actions. The hub registers it, pings it for latency, and broadcasts snapshots when anything changes.
3. The app sends `job.submit` with a job id, app id, action and JSON payload. For image work it also sends one binary frame right after it.
4. The hub checks the app/action pair, payload rules and byte limits. It picks the least busy capable host with a free job slot (active jobs, CPU load, memory pressure and link latency) and sends `job.run`. If every compatible host is full, the job waits in a FIFO queue and is assigned when a slot frees.
5. The hub forwards the input binary frame to that host (or holds it for a queued job until assignment). The agent starts a fresh worker thread. Progress messages flow back to the screen.
6. The host returns `job.result` (summary, metrics, output, byte count) and then one output binary frame. The hub relays both to the screen that owns the job.
7. `AtlasRuntime` combines them into one `AtlasRunResult`. `transportMs = totalMs - computeMs - queueWaitMs`.

### Binary frame format

```
magic "ATLS" (4) | version 1 (1) | reserved (3) | header length (uint32 LE) | JSON header | body bytes
```

The JSON header is `{ "jobId": "...", "purpose": "input" | "output", "bytes": <body length> }`. The hub checks that each frame belongs to the right client/host and job, that input is sent once, that output is sent once, and that the body length matches the declared size. WebSocket compression is disabled on purpose (raw pixels compress poorly and gzip adds latency). The WebSocket payload limit is 56 MB, and the protocol caps an image workload at 48 MB of raw RGBA (12 megapixels).

### Limits

- Up to 64 screens and 16 hosts per hub, 120 tracked jobs and 80 activity events.
- Image uploads are scaled to at most 1280 px on the longest edge in the browser; the kernel accepts up to 4096 px per side and 12 megapixels.
- Prime limit: up to 60,000,000 (default 15,000,000 in the UI).
- Job timeouts: 90 s for `image.effect`, 60 s for `compute.primes` (queue wait counts toward the limit). A socket must send its hello within 10 s. Hosts heartbeat every 3 s and are dropped after 15 s of silence.
- JSON control messages are capped at 256 KB.

## Security and scope

Atlas is built for a **trusted local network**. It does not encrypt traffic, and it does not authenticate hosts or screens. A wrong room code is rejected, but the hub treats a hello with no room code as the home room, and the code is short. So the room code routes invite links; it is not authentication. The hub does validate message shapes, payload limits, binary frame sizes and job ownership, but it is not a security boundary against a hostile device on the same network. Do not expose a hub directly to the internet. If you need to cross an untrusted network, put the hub behind a TLS reverse proxy or a private tunnel and add authentication in front of it.

Host kernels run in worker threads with a memory cap, a timeout and cancellation, not in a hardened sandbox. Only run the agent on a computer you control, and only load apps whose code you trust. The hub itself does no heavy computation: it only schedules, tracks state and forwards frames.

## Project layout

```
src/
  protocol.ts          wire types, catalogs, limits, binary frame codec
  kernels/             image.ts, primes.ts, index.ts (shared kernel entry point)
  server/              hub.ts (room + scheduler + relay), app.ts (HTTP/WS), index.ts (CLI)
  agent/               index.ts (CLI + connection), runner.ts (worker threads), worker.ts
  sdk/                 index.ts (AtlasClient, AtlasRuntime, defineAtlasApp)
web/
  components/          dashboard pages, Pixel Lab, Prime Sprint, panels and modals
  lib/                 context, router, local runtime, workers, formatting helpers
  workers/             local.worker.ts (browser fallback worker)
  styles.css           design system and responsive layout
tests/                 protocol, kernels, SDK and hub integration tests (Vitest)
scripts/demo.mjs       one-command local hub + host demo
.github/workflows/     ci.yml (typecheck, test, build) and pages.yml (GitHub Pages deploy)
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run build` | Build the server, agent and worker with tsup, then the web UI with Vite into `dist/`. |
| `npm run build:pages` | Build the web UI for GitHub Pages in static preview mode. |
| `npm run demo` | Start a hub and a host agent on this computer. |
| `npm run dev` | Build, then start the demo. |
| `npm run hub` | Start only the hub. |
| `npm run agent` | Start only the host agent. |
| `npm run typecheck` | TypeScript check with `tsc --noEmit`. |
| `npm test` | Run the Vitest suite. |
| `npm run check` | Typecheck, test and build. |

## Current limits and next steps

- Discovery is manual: open the invite link or type the hub address. There is no mDNS/QR discovery yet.
- Two reference kernels and two wrapped apps ship today. New apps are added in-tree across the protocol catalog and web UI; there is no external plugin loader yet.
- `src/sdk` is a source-level SDK inside this repository, not a published package.
- The hub serves plain HTTP/WS. For use beyond a trusted LAN, add TLS and authentication at the proxy.
- The host agent runs JavaScript kernels in Node worker threads. Running native binaries or GPU shaders would be a new action type with its own sandboxing and resource rules.
