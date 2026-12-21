import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { LINK_GUIDE, LINK_PROBE_MAX_BYTES } from "../src/lan";
import { createAtlasServer, type AtlasServer } from "../src/server/app";
import {
  PROTOCOL_VERSION,
  decodeBinaryFrame,
  encodeBinaryFrame,
  type HostSpecs,
  type JobResultPayload,
} from "../src/protocol";

const ROOM = "TESTROOM";

const hostSpecs: HostSpecs = {
  name: "Studio PC",
  platform: "linux",
  arch: "x64",
  cpuModel: "Test CPU",
  cores: 8,
  threads: 16,
  memoryBytes: 16 * 1024 ** 3,
  runtime: "Node.js",
  nodeVersion: "v24.0.0",
  maxJobs: 1,
};

type InboxItem = Record<string, any>;

class Inbox {
  readonly items: InboxItem[] = [];
  private wake: (() => void) | null = null;

  constructor(ws: WebSocket) {
    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        const buffer = Buffer.isBuffer(data) ? data : Buffer.concat(data as Buffer[]);
        this.items.push({ type: "__binary", buffer });
      } else {
        try {
          this.items.push(JSON.parse(data.toString()) as InboxItem);
        } catch {
          this.items.push({ type: "__text", text: data.toString() });
        }
      }
      this.wake?.();
    });
  }

  async next(predicate: (msg: InboxItem) => boolean, label: string, timeoutMs = 5000): Promise<InboxItem> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.items.findIndex(predicate);
      if (index >= 0) return this.items.splice(index, 1)[0];
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Timed out waiting for ${label}. Queued: ${JSON.stringify(this.items.map((item) => item.type))}`,
        );
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          this.wake = null;
          resolve();
        }, Math.min(remaining, 80));
        this.wake = () => {
          clearTimeout(timer);
          this.wake = null;
          resolve();
        };
      });
    }
  }

  nextType(type: string, timeoutMs = 5000): Promise<InboxItem> {
    return this.next((msg) => msg.type === type, type, timeoutMs);
  }
}

function openSocket(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 3000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve({ code: 1005, reason: "" });
      return;
    }
    const timer = setTimeout(() => reject(new Error("Socket did not close in time.")), timeoutMs);
    ws.once("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });
}

async function connectHost(port: number, overrides: Partial<HostSpecs> = {}) {
  const ws = await openSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = new Inbox(ws);
  ws.send(
    JSON.stringify({
      type: "agent.hello",
      protocol: PROTOCOL_VERSION,
      room: ROOM,
      specs: { ...hostSpecs, ...overrides },
      apps: ["pixel-lab", "compute-lab"],
      actions: ["image.effect", "compute.primes"],
    }),
  );
  const welcome = await inbox.nextType("agent.welcome");
  return { ws, inbox, hostId: welcome.hostId as string };
}

async function connectClient(port: number, name = "Test Phone", kind = "phone") {
  const ws = await openSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = new Inbox(ws);
  ws.send(
    JSON.stringify({
      type: "client.hello",
      protocol: PROTOCOL_VERSION,
      room: ROOM,
      client: { name, kind, platform: "TestOS" },
    }),
  );
  const welcome = await inbox.nextType("client.welcome");
  return { ws, inbox, clientId: welcome.clientId as string, welcome };
}

function resultFor(computeMs = 12, hasBinary = false, binaryBytes?: number): JobResultPayload {
  return {
    summary: hasBinary ? "Finished pixels." : "Found 25 primes up to 100.",
    metrics: { computeMs, primes: 25 },
    output: { count: 25 },
    hasBinary,
    ...(hasBinary ? { binaryBytes } : {}),
  };
}

describe("Atlas hub integration", () => {
  let atlas: AtlasServer;
  let port: number;
  const sockets: WebSocket[] = [];

  beforeEach(async () => {
    atlas = createAtlasServer({
      port: 0,
      host: "127.0.0.1",
      roomCode: ROOM,
      roomName: "Test Atlas",
      webDir: null,
      logger: null,
    });
    const address = await atlas.start();
    port = address.port;
  });

  afterEach(async () => {
    for (const ws of sockets.splice(0)) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.terminate();
    }
    await atlas.close();
  });

  it("serves health and info endpoints and rejects unknown API routes", async () => {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, service: "atlas-hub", hosts: 0, clients: 0 });

    const info = await fetch(`http://127.0.0.1:${port}/api/info`);
    expect(info.status).toBe(200);
    const infoBody = await info.json();
    expect(infoBody).toMatchObject({
      name: "Atlas",
      protocol: PROTOCOL_VERSION,
      room: { name: "Test Atlas", code: ROOM },
    });
    expect(Array.isArray(infoBody.lanUrls)).toBe(true);

    expect((await fetch(`http://127.0.0.1:${port}/api/nope`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${port}/`, { method: "POST" })).status).toBe(404);
  });

  it("serves a CORS link probe for native app checks", async () => {
    const info = await fetch(`http://127.0.0.1:${port}/api/info`, {
      headers: { Origin: "http://localhost" },
    });
    expect(info.headers.get("access-control-allow-origin")).toBe("*");

    const preflight = await fetch(`http://127.0.0.1:${port}/api/link-probe`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Content-Type");

    const down = await fetch(`http://127.0.0.1:${port}/api/link-probe`);
    expect(down.status).toBe(200);
    expect(down.headers.get("access-control-allow-origin")).toBe("*");
    expect(down.headers.get("content-length")).toBe(String(LINK_GUIDE.probeBytes));
    expect((await down.arrayBuffer()).byteLength).toBe(LINK_GUIDE.probeBytes);

    const up = await fetch(`http://127.0.0.1:${port}/api/link-probe`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.alloc(4096, 7),
    });
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ ok: true, bytes: 4096 });

    const tooBig = await fetch(`http://127.0.0.1:${port}/api/link-probe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(LINK_PROBE_MAX_BYTES + 1),
      },
      body: Buffer.alloc(LINK_PROBE_MAX_BYTES + 1),
    });
    expect(tooBig.status).toBe(413);
    expect((await fetch(`http://127.0.0.1:${port}/api/link-probe`, { method: "PUT" })).status).toBe(405);
  });

  it("rejects clients and hosts with the wrong room or protocol", async () => {
    const ws = await openSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(ws);
    const inbox = new Inbox(ws);
    ws.send(
      JSON.stringify({
        type: "client.hello",
        protocol: PROTOCOL_VERSION,
        room: "WRONG1",
        client: { name: "Lost phone", kind: "phone" },
      }),
    );
    const error = await inbox.nextType("error");
    expect(error.code).toBe("ROOM_NOT_FOUND");
    expect(await waitForClose(ws)).toMatchObject({ code: 4004 });

    const host = await openSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(host);
    const hostInbox = new Inbox(host);
    host.send(
      JSON.stringify({
        type: "agent.hello",
        protocol: 99,
        specs: hostSpecs,
        apps: ["pixel-lab"],
        actions: ["image.effect"],
      }),
    );
    expect((await hostInbox.nextType("error")).code).toBe("PROTOCOL_MISMATCH");
    expect(await waitForClose(host)).toMatchObject({ code: 4001 });
  });

  it("registers a client, reports NO_HOST work, and tracks presence in snapshots", async () => {
    const client = await connectClient(port);
    sockets.push(client.ws);
    expect(client.welcome.snapshot.room).toMatchObject({ name: "Test Atlas", code: ROOM });
    expect(client.welcome.snapshot.clients).toHaveLength(1);
    expect(client.welcome.snapshot.clients[0]).toMatchObject({ name: "Test Phone", kind: "phone" });

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_nohost1",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 100 },
        hasBinary: false,
      }),
    );
    const error = await client.inbox.nextType("job.error");
    expect(error).toMatchObject({ jobId: "job_nohost1", code: "NO_HOST" });
    const snapshot = atlas.hub.getSnapshot();
    expect(snapshot.jobs[0]).toMatchObject({ id: "job_nohost1", status: "unassigned" });
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    expect(health.clients).toBe(1);
  });

  it("schedules a job, relays progress and completes it", async () => {
    const host = await connectHost(port);
    const client = await connectClient(port);
    sockets.push(host.ws, client.ws);
    await client.inbox.nextType("snapshot"); // host joined before this client's welcome

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_primes1",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 100 },
        hasBinary: false,
      }),
    );
    const assigned = await client.inbox.nextType("job.assigned");
    expect(assigned).toMatchObject({ jobId: "job_primes1", hostId: host.hostId, hostName: "Studio PC" });
    const run = await host.inbox.nextType("job.run");
    expect(run).toMatchObject({
      jobId: "job_primes1",
      appId: "compute-lab",
      action: "compute.primes",
      payload: { limit: 100 },
      hasBinary: false,
    });

    host.ws.send(JSON.stringify({ type: "job.accepted", jobId: "job_primes1" }));
    host.ws.send(JSON.stringify({ type: "job.progress", jobId: "job_primes1", progress: 0.5, note: "halfway" }));
    const progress = await client.inbox.nextType("job.progress");
    expect(progress).toMatchObject({ jobId: "job_primes1", progress: 0.5, note: "halfway" });

    host.ws.send(
      JSON.stringify({ type: "job.result", jobId: "job_primes1", result: resultFor(12) }),
    );
    const result = await client.inbox.nextType("job.result");
    expect(result).toMatchObject({
      jobId: "job_primes1",
      hostId: host.hostId,
      hostName: "Studio PC",
      result: { summary: "Found 25 primes up to 100.", hasBinary: false, metrics: { computeMs: 12 } },
      queueWaitMs: 0,
    });
    expect(result.totalMs).toBeGreaterThanOrEqual(0);
    const job = atlas.hub.getSnapshot().jobs[0];
    expect(job).toMatchObject({ id: "job_primes1", status: "done", computeMs: 12, summary: "Found 25 primes up to 100." });
  });

  it("forwards binary input and output frames for image work", async () => {
    const host = await connectHost(port);
    const client = await connectClient(port);
    sockets.push(host.ws, client.ws);
    const input = new Uint8Array([10, 20, 30, 255, 40, 50, 60, 128, 70, 80, 90, 255, 100, 110, 120, 200]);
    const output = input.map((value, index) => (index % 4 === 3 ? value : 255 - value));

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_img0001",
        appId: "pixel-lab",
        action: "image.effect",
        payload: { width: 4, height: 1, effect: "noir", intensity: 100, seed: 1 },
        hasBinary: true,
        binaryBytes: input.byteLength,
      }),
    );
    const inputFrame = encodeBinaryFrame({ jobId: "job_img0001", purpose: "input" }, input);
    client.ws.send(inputFrame, { binary: true });

    expect(await client.inbox.nextType("job.assigned")).toMatchObject({ jobId: "job_img0001" });
    const run = await host.inbox.nextType("job.run");
    expect(run).toMatchObject({ hasBinary: true, binaryBytes: 16, action: "image.effect" });
    const forwarded = await host.inbox.next((msg) => msg.type === "__binary", "input binary frame");
    expect(decodeBinaryFrame(forwarded.buffer as Buffer)).toMatchObject({
      header: { jobId: "job_img0001", purpose: "input", bytes: 16 },
    });
    expect([...decodeBinaryFrame(forwarded.buffer as Buffer).body]).toEqual([...input]);

    host.ws.send(JSON.stringify({ type: "job.result", jobId: "job_img0001", result: resultFor(30, true, 16) }));
    host.ws.send(encodeBinaryFrame({ jobId: "job_img0001", purpose: "output" }, output), { binary: true });

    const result = await client.inbox.nextType("job.result");
    expect(result.result).toMatchObject({ hasBinary: true, binaryBytes: 16 });
    const back = await client.inbox.next((msg) => msg.type === "__binary", "output binary frame");
    const decoded = decodeBinaryFrame(back.buffer as Buffer);
    expect(decoded.header).toEqual({ jobId: "job_img0001", purpose: "output", bytes: 16 });
    expect([...decoded.body]).toEqual([...output]);
    expect(atlas.hub.getSnapshot().jobs[0]).toMatchObject({ status: "done", bytesIn: 16, bytesOut: 16 });
  });

  it("rejects mismatched apps, oversized binary claims and duplicate job ids", async () => {
    const host = await connectHost(port);
    const client = await connectClient(port);
    sockets.push(host.ws, client.ws);

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_badapp1",
        appId: "pixel-lab",
        action: "compute.primes",
        payload: {},
        hasBinary: false,
      }),
    );
    expect(await client.inbox.nextType("job.error")).toMatchObject({ jobId: "job_badapp1", code: "BAD_JOB" });

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_badbin1",
        appId: "pixel-lab",
        action: "image.effect",
        payload: {},
        hasBinary: true,
        binaryBytes: 64 * 1024 * 1024,
      }),
    );
    expect(await client.inbox.nextType("job.error")).toMatchObject({ jobId: "job_badbin1", code: "BAD_JOB" });

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_nobin01",
        appId: "pixel-lab",
        action: "image.effect",
        payload: {},
        hasBinary: false,
      }),
    );
    expect(await client.inbox.nextType("job.error")).toMatchObject({ jobId: "job_nobin01", code: "BAD_JOB" });

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_dupe001",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 10 },
        hasBinary: false,
      }),
    );
    await client.inbox.nextType("job.assigned");
    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_dupe001",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 10 },
        hasBinary: false,
      }),
    );
    expect(await client.inbox.nextType("error")).toMatchObject({ code: "DUPLICATE_JOB" });
  });

  it("cancels a running job and fails it when the host disconnects", async () => {
    const host = await connectHost(port);
    const client = await connectClient(port);
    sockets.push(host.ws, client.ws);

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_cancel1",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 10 },
        hasBinary: false,
      }),
    );
    await host.inbox.nextType("job.run");
    client.ws.send(JSON.stringify({ type: "job.cancel", jobId: "job_cancel1" }));
    expect(await host.inbox.nextType("job.cancel")).toMatchObject({ jobId: "job_cancel1" });
    expect(await client.inbox.nextType("job.cancelled")).toMatchObject({ jobId: "job_cancel1" });
    expect(atlas.hub.getSnapshot().jobs.find((job) => job.id === "job_cancel1")?.status).toBe("cancelled");

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_drop001",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 10 },
        hasBinary: false,
      }),
    );
    await host.inbox.nextType("job.run");
    host.ws.close();
    expect(await client.inbox.nextType("job.error")).toMatchObject({ jobId: "job_drop001", code: "HOST_DISCONNECTED" });
    expect(atlas.hub.getSnapshot().hosts).toHaveLength(0);
  });

  it("fails over to a second host when the first is at capacity", async () => {
    const first = await connectHost(port, { name: "First PC", maxJobs: 1 });
    const second = await connectHost(port, { name: "Second PC", maxJobs: 1 });
    const client = await connectClient(port);
    sockets.push(first.ws, second.ws, client.ws);

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_slot001",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 10 },
        hasBinary: false,
      }),
    );
    const assignedFirst = await client.inbox.nextType("job.assigned");
    expect(assignedFirst.hostId).toBe(first.hostId);
    await first.inbox.nextType("job.run");

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_slot002",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 10 },
        hasBinary: false,
      }),
    );
    const assignedSecond = await client.inbox.nextType("job.assigned");
    expect(assignedSecond.hostId).toBe(second.hostId);
    await second.inbox.nextType("job.run");

    const hosts = atlas.hub.getSnapshot().hosts;
    expect(hosts.find((host) => host.id === first.hostId)?.load.activeJobs).toBe(1);
    expect(hosts.find((host) => host.id === second.hostId)?.load.activeJobs).toBe(1);
  });

  it("queues a job when every compatible host is at capacity and assigns it when a slot frees", async () => {
    const host = await connectHost(port, { maxJobs: 1 });
    const client = await connectClient(port);
    sockets.push(host.ws, client.ws);

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_queue01",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 100 },
        hasBinary: false,
      }),
    );
    expect(await client.inbox.nextType("job.assigned")).toMatchObject({ jobId: "job_queue01", hostId: host.hostId });
    await host.inbox.nextType("job.run");

    client.ws.send(
      JSON.stringify({
        type: "job.submit",
        jobId: "job_queue02",
        appId: "compute-lab",
        action: "compute.primes",
        payload: { limit: 100 },
        hasBinary: false,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(atlas.hub.getSnapshot().jobs.find((job) => job.id === "job_queue02")?.status).toBe("queued");
    expect(client.inbox.items.some((msg) => msg.type === "job.assigned" && msg.jobId === "job_queue02")).toBe(false);
    expect(atlas.hub.getSnapshot().hosts[0]?.load.activeJobs).toBe(1);

    host.ws.send(JSON.stringify({ type: "job.result", jobId: "job_queue01", result: resultFor(10) }));
    expect(await client.inbox.nextType("job.result")).toMatchObject({ jobId: "job_queue01" });
    const assignedSecond = await client.inbox.nextType("job.assigned");
    expect(assignedSecond).toMatchObject({ jobId: "job_queue02", hostId: host.hostId });
    expect(assignedSecond.queueWaitMs).toBeGreaterThanOrEqual(100);
    expect(await host.inbox.nextType("job.run")).toMatchObject({ jobId: "job_queue02", payload: { limit: 100 } });
    expect(atlas.hub.getSnapshot().hosts[0]?.load.activeJobs).toBe(1);

    host.ws.send(JSON.stringify({ type: "job.result", jobId: "job_queue02", result: resultFor(8) }));
    expect(await client.inbox.nextType("job.result")).toMatchObject({ jobId: "job_queue02", queueWaitMs: assignedSecond.queueWaitMs });
    expect(atlas.hub.getSnapshot().jobs.find((job) => job.id === "job_queue02")?.status).toBe("done");
  });

  it("buffers input bytes for a queued image job and forwards them on assignment", async () => {
    const host = await connectHost(port, { maxJobs: 1 });
    const client = await connectClient(port);
    sockets.push(host.ws, client.ws);
    const firstInput = new Uint8Array(16).fill(11);
    const secondInput = new Uint8Array(16).fill(22);

    const submitImage = (jobId: string, input: Uint8Array) => {
      client.ws.send(
        JSON.stringify({
          type: "job.submit",
          jobId,
          appId: "pixel-lab",
          action: "image.effect",
          payload: { width: 4, height: 1, effect: "noir", intensity: 100, seed: 1 },
          hasBinary: true,
          binaryBytes: input.byteLength,
        }),
      );
      client.ws.send(encodeBinaryFrame({ jobId, purpose: "input" }, input), { binary: true });
    };

    submitImage("job_imgq001", firstInput);
    await client.inbox.nextType("job.assigned");
    await host.inbox.nextType("job.run");
    await host.inbox.next((msg) => msg.type === "__binary", "first input binary");

    submitImage("job_imgq002", secondInput);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(atlas.hub.getSnapshot().jobs.find((job) => job.id === "job_imgq002")?.status).toBe("queued");

    host.ws.send(JSON.stringify({ type: "job.result", jobId: "job_imgq001", result: resultFor(5, true, 16) }));
    host.ws.send(encodeBinaryFrame({ jobId: "job_imgq001", purpose: "output" }, firstInput), { binary: true });
    await client.inbox.nextType("job.result");
    await client.inbox.next((msg) => msg.type === "__binary", "first output binary");

    const assigned = await client.inbox.nextType("job.assigned");
    expect(assigned).toMatchObject({ jobId: "job_imgq002", hostId: host.hostId });
    expect(await host.inbox.nextType("job.run")).toMatchObject({ jobId: "job_imgq002", hasBinary: true, binaryBytes: 16 });
    const forwarded = await host.inbox.next((msg) => msg.type === "__binary", "queued input binary");
    const decoded = decodeBinaryFrame(forwarded.buffer as Buffer);
    expect(decoded.header).toEqual({ jobId: "job_imgq002", purpose: "input", bytes: 16 });
    expect([...decoded.body]).toEqual([...secondInput]);

    host.ws.send(JSON.stringify({ type: "job.result", jobId: "job_imgq002", result: resultFor(5, true, 16) }));
    host.ws.send(encodeBinaryFrame({ jobId: "job_imgq002", purpose: "output" }, secondInput), { binary: true });
    expect(await client.inbox.nextType("job.result")).toMatchObject({ jobId: "job_imgq002" });
    const back = await client.inbox.next((msg) => msg.type === "__binary", "second output binary");
    expect([...decodeBinaryFrame(back.buffer as Buffer).body]).toEqual([...secondInput]);
  });
});
