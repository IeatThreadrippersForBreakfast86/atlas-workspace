# Atlas

**A local computing workspace.** Atlas wraps an app so the screen in your hand keeps the display, touch input and UI, while a nearby computer supplies the compute.

Open an Atlas app on a phone. The phone decodes the photo (or draws the chart, or takes the input) and renders the interface. The heavy task goes over the local network to a host agent on a computer in the same room. The host runs it in a worker thread and sends the result back. If no computer is online, the wrapped app can fall back to a small worker on the phone.

No cloud account, no build step for the user on the phone, and no photo upload to a server on the internet.

**Static preview:** <https://ieatthreadrippersforbreakfast86.github.io/atlas-workspace/> hosts the web UI on GitHub Pages. GitHub Pages cannot run the Node hub, so that page runs the apps on the device and shows no hosts. Run the workspace from this repository to use host jobs.

**LAN app:** `android/` and `ios/` wrap the same UI with Capacitor; `desktop/` wraps it with Electron for Windows and Linux. The app pairs with a hub on your local network, saves the hub address, and includes a link-speed check. See [Run the app over LAN](#run-the-app-over-lan).

**100 Mbps LAN design:** Atlas is sized for a **100 Mbps local-only link**. Photos are capped at 1.25 megapixels so the worst-case round trip is 10 MB, inside a 1 s transfer budget on a 100 Mbps link. See [Link speed guide](#link-speed-guide).

## What is in this repository

- **Hub** (`src/server`): one small Node server for the room. It serves the web UI, accepts WebSocket connections, tracks screens and hosts, picks a host for each job, and relays JSON control messages and binary data frames.
- **Host agent** (`src/agent`): a Node CLI for a computer. It reports the CPU, threads, memory and GPU to the hub, receives jobs and runs each one in a fresh worker thread.
- **Kernels** (`src/kernels`): pure compute code shared by the Node worker and the browser worker. This repository ships `image.effect` (three photo looks) and `compute.primes` (a prime-count sieve).
- **App SDK** (`src/sdk`): `AtlasClient`, `AtlasRuntime`, `defineAtlasApp`. Wrapped apps call `runtime.wrap(app).run(task, options)` and get back the result plus which runner did the work, compute time, handoff time and the job id.
- **LAN helpers** (`src/lan.ts`, `src/sdk/link-probe.ts`): hub address normalization, 100 Mbps link grading, photo sizing and the `measureHubLink` probe. The hub answers `/api/link-probe` with 4 MiB down and accepts 4 MiB up.
- **App shells** (`android/`, `ios/`, `desktop/`, `capacitor.config.ts`): Capacitor 9 projects for Android and iOS, plus an Electron 45 desktop shell for Windows and Linux. Each loads the built UI from inside the app and pairs with a hub over LAN. The pairing screen appears when no hub is saved.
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

## Run the app over LAN

The `android/` and `ios/` projects wrap the web UI in a Capacitor 9 shell. The `desktop/` project wraps the same UI in an Electron 45 shell for Windows 11 and Linux desktops such as Lubuntu. The UI and its assets are bundled inside each app. The app does not load the UI from the internet or from the hub: it opens a pairing screen, connects to the hub on the LAN, then opens one WebSocket to it.

**Target versions**

| App | Target | Runs on |
| --- | --- | --- |
| Android APK | Android 17 (API 37), `compileSdk` and `targetSdk` 37 | Android 8.0 (API 26) or newer |
| Windows portable exe | Windows 11 Pro, x64 | Windows 10/11 x64 |
| Linux AppImage and deb | Lubuntu / Ubuntu, x64 | Lubuntu 22.04 or newer (x64) |
| iOS | iOS 16 or newer | iPhone and iPad on iOS 16+ |

**Build requirements**

- Node.js 24 or newer for the app builds. The hub itself still runs on Node.js 22 or newer.
- Android: JDK 21 and Android SDK 37 with platform `android-37.0` and build-tools `37.0.0`. Use Android Studio 2026.1.4 or newer, or the command-line SDK tools with `JAVA_HOME` and `ANDROID_HOME` set. The app targets Android 17 (API 37) and runs on Android 8.0 (API 26) or newer.
- iOS: macOS with Xcode 27 or newer. The app runs on iOS 16 or newer.
- Windows and Linux: no extra system packages are needed to build the desktop apps. `npm run desktop:windows` builds the portable Windows exe on Linux or Windows without Wine. `npm run desktop:linux` builds the AppImage and deb on Linux.

**Start a hub**

On the computer that will run the hub and the host agent:

```bash
npm install
npm run build
npm run demo
```

The hub prints a Network workspace address, for example `http://192.168.1.20:3000`.

**Build the apps**

```bash
npm install
npm run app:sync        # build the web UI and copy it into android/ and ios/
npm run app:android:apk # build the Android 17 APK with Gradle (no Android Studio needed)
npm run app:android     # build, sync and open Android Studio
npm run app:ios         # build, sync and open Xcode (macOS only)
npm run desktop:start   # run the desktop app from source (Electron)
npm run desktop:windows # build release/Atlas-0.1.0-windows-x64.exe
npm run desktop:linux   # build the release AppImage and deb for Lubuntu
```

`npm run build` builds the web UI for the hub; it does not copy files into the native projects. Use `npm run app:sync` after web changes, or run one of the desktop build scripts, which rebuild the web UI first.

**Build outputs and install steps**

- **Android:** `android/app/build/outputs/apk/debug/app-debug.apk` is a debug-signed APK that targets Android 17 (API 37) and runs on Android 8.0 or newer. Install it with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`, or copy it to the phone and open it. Android asks you to allow installs from this source. The debug key is for testing; sign with your own release key before publishing.
- **Windows 11:** `release/Atlas-0.1.0-windows-x64.exe` is a portable app. Copy it to the Windows PC and double-click it. It is unsigned, so SmartScreen may warn you: choose **More info → Run anyway**. It is a screen client, not an installer.
- **Lubuntu:** `release/Atlas-0.1.0-linux-x86_64.AppImage` runs without install (`chmod +x` it, then double-click or run it). Or install `release/Atlas-0.1.0-linux-amd64.deb` with `sudo apt install ./release/Atlas-0.1.0-linux-amd64.deb`. If the AppImage does not start on an older Lubuntu, install `libfuse2` or use the deb package. The desktop file and window class use `atlas.desktop`, so the running window links to the app icon in the panel.
- **Android Studio / Xcode:** run `npm run app:android` or `npm run app:ios`, select a device or emulator on the same Wi-Fi and press Run. The first Gradle or Xcode build can take a few minutes while it downloads tools.

The desktop app is a screen client like the phone app. It serves the bundled UI on a random loopback address (`127.0.0.1`), loads it with `?app=1`, and uses the same pairing screen, saved hub and link check. The hub and host agent still run with Node.js on a computer, as shown in [Quickstart](#quickstart). The generated install files are written to `release/` (ignored by git); rebuild them with the scripts above.

**Pair the app with the hub**

1. Open Atlas on the phone or desktop. The first screen asks for the hub address.
2. Type the Network address, for example `192.168.1.20:3000`. If you omit the port, Atlas uses 3000. For an HTTPS hub, type the full address with `https://`; the app then uses `wss://` for the socket.
3. The room code is optional. Leave it empty to join the hub's home room. If you enter a code, Atlas checks it against the hub before saving.
4. Press Connect. Atlas saves the hub address on this device and joins the room. On the next launch it reconnects by itself.

The **Network** page shows the saved hub, a **Check link** button and a **Change hub** button. The link check measures this device's link to the hub, not the hub-to-host link. If the hub restarts with a new room code, the app offers a **Reconnect to this hub** button that clears the old code and joins the home room again.

**What the app allows on the network**

- Android uses `androidScheme: "http"` and a network security config that permits cleartext traffic. This lets the WebView open `ws://` and `http://` LAN addresses without mixed-content blocks.
- iOS allows local networking through `NSAppTransportSecurity` / `NSAllowsLocalNetworking` and declares `NSLocalNetworkUsageDescription`.
- The hub's read-only endpoints send `Access-Control-Allow-Origin: *` so the app (origin `http://localhost` on Android/iOS, or `http://127.0.0.1:<port>` in the desktop app) can read `/api/info` and run the link probe.
- The Windows and Linux desktop apps load the UI from `http://127.0.0.1` inside Electron. The window has Node.js access off and opens repository links in the system browser. Plain `http://` and `ws://` LAN hubs work without extra flags.
- Plain HTTP/WS means no encryption and no app authentication. Use it only on a network you trust.

**Test the app flow in a desktop browser**

Open the hub page with `?app=1` on a computer, for example `http://localhost:3000/?app=1`. The same pairing screen appears. You can also prefill a hub with `?app=1&hub=http://192.168.1.20:3000&room=CODE`. This is a development aid; the app uses the same code path.

## Link speed guide

**Atlas is designed for a local-only LAN and a 100 Mbps link.** The target is 100 Mbps (100BASE-TX Ethernet or a strong 5 GHz Wi-Fi link). A full 100 Mbps Ethernet link measures about 90–94 Mbps after TCP overhead, so the link check grades **90 Mbps measured or more** as **Smooth**. Use the result from **Network → Check link**, not the link rate shown in Wi-Fi settings. No job data goes over the internet.

**100 Mbps design choices**

- Pixel Lab sends raw RGBA pixels (4 bytes per pixel) in one binary frame each way. Raw pixels add no compression delay, and a 100 Mbps link is fast enough for them.
- Photos are scaled to at most 1280 px on the longest edge and **1.25 megapixels**. A 1280 × 960 photo stays full size. A 1280 × 1280 photo becomes 1118 × 1118.
- The worst-case round trip is **10 MB** (5 MB each way). At 100 Mbps that takes about **0.8 s**; at 90 Mbps about **0.9 s**. Add about 0.2–1 s for compute on the host.
- The hub and host use one WebSocket, and the link check moves 4 MiB each way (8 MiB total) to measure a 100 Mbps link with good accuracy.

| Measured link (slower direction) | Worst-case photo, 10 MB round trip | Typical 1280 × 960 photo, 9.8 MB round trip | Result in Pixel Lab |
| --- | --- | --- | --- |
| 100 Mbps | ~0.8 s transfer | ~0.8 s transfer | Smooth |
| 90 Mbps (full 100 Mbps link) | ~0.9 s transfer | ~0.9 s transfer | Smooth |
| 50 Mbps | ~1.6 s transfer | ~1.6 s transfer | Ready (minimum) |
| 20 Mbps | ~4.0 s transfer | ~3.9 s transfer | Slow |
| 10 Mbps | ~8.0 s transfer | ~7.9 s transfer | Too slow |

- **Smooth: 90 Mbps measured or more.** This fills a 100 Mbps link and keeps the worst-case photo inside the 1 s transfer budget.
- **Minimum: 50 Mbps measured.** Photo jobs work, but the transfer takes about 1.6 s for the largest photo.
- **Reply time:** keep it under about 10 ms. Higher reply time adds delay to every handoff. The link check reports the best of three health checks.
- **Wi-Fi band:** use 5 GHz (Wi-Fi 5 / 802.11ac or Wi-Fi 6) or 6 GHz. Wi-Fi shares airtime between both directions, so a 100 Mbps Wi-Fi link rate often measures 50–70 Mbps. Wire the hub and host to the router, or the computer to the hub, when you can.
- **Two Wi-Fi hops:** if both the hub and the host computer use Wi-Fi, pixels cross the air twice in each direction. Connect the host to the hub by Ethernet, or run the agent on the same computer as the hub, when you can.
- **Local only:** the apps bundle their scripts and fonts, and job data stays between the screen, hub and hosts on your LAN. Atlas needs no internet connection.
- **Prime Sprint** sends no image data, only small control messages. It works on almost any working link; speed matters much more for photo jobs.
- **Not enough speed?** Stay on 5 GHz, move closer to the router, reduce interference, or use a smaller photo. The current apps send still images, not video. Live video frames would need a much higher target (about 1 Gbps for raw 1080p60), so revisit this guide before adding video.

The link check sends 4 MiB from the hub to the screen and 4 MiB back, then grades the slower direction. Results depend on Wi-Fi conditions at that moment.

### Options

| Process | Options | Environment |
| --- | --- | --- |
| `npm run hub` | `--port`, `--host`, `--name <workspace>`, `--room <code>` | `PORT`, `ATLAS_PORT`, `ATLAS_HOST`, `ATLAS_ROOM_NAME`, `ATLAS_ROOM` |
| `npm run agent` | `--hub <url>`, `--room <code>`, `--name <name>`, `--gpu <label>`, `--max-jobs <n>` | `ATLAS_HUB`, `ATLAS_ROOM`, `ATLAS_HOST_NAME`, `ATLAS_GPU` |
| `npm run demo` | `--port`, `--room`, `--name <host name>` | same as above |

The hub exposes `GET /api/health`, `GET /api/info` and the link probe (`GET`, `POST` and `OPTIONS /api/link-probe`). The info endpoint includes `lanUrls`, the LAN addresses of the hub. When the dashboard is opened on `localhost`, the invite dialog and Network page use the first LAN URL for the phone link and the agent command so another device can reach the hub. These API routes send `Access-Control-Allow-Origin: *` so the native app (origin `http://localhost`) can read them from a LAN hub. The probe routes are read-only or discard the upload; they do not change room state.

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
- Image uploads are scaled to at most 1280 px on the longest edge and 1.25 megapixels in the browser; the kernel accepts up to 4096 px per side and 12 megapixels.
- Prime limit: up to 60,000,000 (default 15,000,000 in the UI).
- Job timeouts: 90 s for `image.effect`, 60 s for `compute.primes` (queue wait counts toward the limit). A socket must send its hello within 10 s. Hosts heartbeat every 3 s and are dropped after 15 s of silence.
- JSON control messages are capped at 256 KB.

## Security and scope

Atlas is built for a **trusted local network**. It does not encrypt traffic, and it does not authenticate hosts or screens. A wrong room code is rejected, but the hub treats a hello with no room code as the home room, and the code is short. So the room code routes invite links; it is not authentication. The hub does validate message shapes, payload limits, binary frame sizes and job ownership, but it is not a security boundary against a hostile device on the same network. Do not expose a hub directly to the internet. If you need to cross an untrusted network, put the hub behind a TLS reverse proxy or a private tunnel and add authentication in front of it.

The native app also keeps plain HTTP/WS on purpose. Android uses `androidScheme: "http"` with cleartext traffic, and iOS allows local networking in `Info.plist`. This is what lets the app talk to `http://192.168.x.x:3000`. Use it only on a trusted LAN. If you point the app at a hub behind HTTPS, enter the full `https://` address; the app then uses `wss://` for the socket.

Host kernels run in worker threads with a memory cap, a timeout and cancellation, not in a hardened sandbox. Only run the agent on a computer you control, and only load apps whose code you trust. The hub itself does no heavy computation: it only schedules, tracks state and forwards frames.

## Project layout

```
src/
  protocol.ts          wire types, catalogs, limits, binary frame codec
  lan.ts               LAN address helpers, link score thresholds, shared types
  kernels/             image.ts, primes.ts, index.ts (shared kernel entry point)
  server/              hub.ts (room + scheduler + relay), app.ts (HTTP/WS), index.ts (CLI)
  agent/               index.ts (CLI + connection), runner.ts (worker threads), worker.ts
  sdk/                 index.ts (AtlasClient, AtlasRuntime, defineAtlasApp), link-probe.ts (measureHubLink)
web/
  components/          dashboard pages, pairing screen, link check, Pixel Lab, Prime Sprint, panels and modals
  lib/                 context, router, local runtime, workers, formatting helpers
  workers/             local.worker.ts (browser fallback worker)
  styles.css           design system and responsive layout
tests/                 protocol, LAN helpers, link probe, kernels, SDK and hub integration tests (Vitest)
scripts/demo.mjs       one-command local hub + host demo
android/, ios/         Capacitor 9 native shells (targets Android 17 / API 37; runs Android 8+; iOS 16+)
desktop/               Electron 45 desktop shell for Windows and Linux (x64)
build/                 Desktop app icon sources and generated PNG/ICO icons
capacitor.config.ts    App id, web directory and cleartext LAN settings
.github/workflows/     ci.yml (typecheck, test, build) and pages.yml (GitHub Pages deploy)
```

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run build` | Build the server, agent and worker with tsup, then the web UI with Vite into `dist/`. |
| `npm run build:pages` | Build the web UI for GitHub Pages in static preview mode. |
| `npm run app:sync` | Build the web UI and copy it into the Android and iOS projects. |
| `npm run app:android:apk` | Build the Android 17 debug APK with Gradle. |
| `npm run app:android` | Build, sync and open the Android project in Android Studio. |
| `npm run app:ios` | Build, sync and open the iOS project in Xcode (macOS only). |
| `npm run desktop:start` | Build the web UI and run the Electron desktop app from source. |
| `npm run desktop:windows` | Build the portable Windows 11 x64 exe into `release/`. |
| `npm run desktop:linux` | Build the Lubuntu AppImage and deb packages into `release/`. |
| `npm run demo` | Start a hub and a host agent on this computer. |
| `npm run dev` | Build, then start the demo. |
| `npm run hub` | Start only the hub. |
| `npm run agent` | Start only the host agent. |
| `npm run typecheck` | TypeScript check with `tsc --noEmit`. |
| `npm test` | Run the Vitest suite. |
| `npm run check` | Typecheck, test and build. |

## Current limits and next steps

- App pairing is manual: type the hub address (and an optional room code) on the pairing screen. The app does not search the LAN with mDNS or UDP broadcast yet, and there is no QR scanner.
- The Android and iOS shells use Capacitor's default icons and splash screens and a cleartext policy for LAN use. The Android APK is debug-signed, and the Windows and Linux desktop builds are unsigned. There is no store signing or release pipeline yet. The desktop apps are screen clients; the hub and host agent still run with Node.js.
- The link speed guide covers the current still-image pipeline. Add a new measurement and target before adding live video or larger images.
- Two reference kernels and two wrapped apps ship today. New apps are added in-tree across the protocol catalog and web UI; there is no external plugin loader yet.
- `src/sdk` is a source-level SDK inside this repository, not a published package.
- The hub serves plain HTTP/WS. For use beyond a trusted LAN, add TLS and authentication at the proxy.
- The host agent runs JavaScript kernels in Node worker threads. Running native binaries or GPU shaders would be a new action type with its own sandboxing and resource rules.
