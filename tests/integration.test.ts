import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createAtlasServer, type AtlasServer } from "../src/server/app";
import {
  PROTOCOL_VERSION,
  type HostSpecs,
  type JobResultPayload,
} from "../src/protocol";
import { AtlasClient, AtlasRuntime, defineAtlasApp } from "../src/sdk";

const ROOM = "INTEGROOM";

const specs: HostSpecs = {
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

function resultFor(computeMs: number): JobResultPayload {
  return {
    summary: "Found 25 primes up to 100.",
    metrics: { computeMs, primes: 25 },
    output: { count: 25 },
    hasBinary: false,
  };
}

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

interface ManualHost {
  ws: WebSocket;
  runs: Array<Record<string, any>>;
  sendResult: (jobId: string, computeMs?: number) => void;
  close: () => void;
}

async function connectManualHost(port: number): Promise<ManualHost> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const runs: Array<Record<string, any>> = [];
  const welcome = new Promise<void>((resolve, reject) => {
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString()) as Record<string, any>;
      if (msg.type === "agent.welcome") resolve();
      if (msg.type === "job.run") runs.push(msg);
    });
    ws.once("error", reject);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(
    JSON.stringify({
      type: "agent.hello",
      protocol: PROTOCOL_VERSION,
      room: ROOM,
      specs,
      apps: ["pixel-lab", "compute-lab"],
      actions: ["image.effect", "compute.primes"],
    }),
  );
  await welcome;
  return {
    ws,
    runs,
    sendResult(jobId, computeMs = 5) {
      ws.send(JSON.stringify({ type: "job.result", jobId, result: resultFor(computeMs) }));
    },
    close() {
      ws.terminate();
    },
  };
}

describe("Atlas SDK against a real hub", () => {
  let atlas: AtlasServer;
  let port: number;
  let client: AtlasClient;
  let host: ManualHost | null = null;

  beforeEach(async () => {
    atlas = createAtlasServer({
      port: 0,
      host: "127.0.0.1",
      roomCode: ROOM,
      roomName: "Integration Atlas",
      webDir: null,
      logger: null,
    });
    const address = await atlas.start();
    port = address.port;
  });

  afterEach(async () => {
    client?.disconnect();
    host?.close();
    host = null;
    await atlas.close();
  });

  function openClient(): AtlasClient {
    const opened = new AtlasClient({
      url: `ws://127.0.0.1:${port}/ws`,
      room: ROOM,
      client: { name: "Test phone", kind: "phone", platform: "TestOS" },
    });
    opened.connect();
    return opened;
  }

  it("runs a wrapped task on a host and gives the app the host specs", async () => {
    host = await connectManualHost(port);
    client = openClient();
    await waitFor(
      () => client.getState().status === "connected" && (client.getState().snapshot?.hosts.length ?? 0) === 1,
      "client and host",
    );

    host.ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString()) as Record<string, any>;
      if (msg.type === "job.run") host?.sendResult(msg.jobId);
    });

    const app = defineAtlasApp({
      id: "compute-lab",
      name: "Prime Sprint",
      tasks: { count: { action: "compute.primes" } },
    });
    const runtime = new AtlasRuntime(client);
    expect(runtime.hostsFor(app, "count")).toHaveLength(1);
    expect(runtime.hostsFor(app, "count")[0]).toMatchObject({ name: "Studio PC", threads: 16, cores: 8 });

    const assigned: Array<{ hostName: string; threads?: number }> = [];
    const result = await runtime.wrap(app).run("count", {
      payload: { limit: 100 },
      prefer: "host",
      onAssigned: (info) => assigned.push({ hostName: info.hostName, threads: info.host?.threads }),
    });

    expect(result.ranOn).toBe("host");
    expect(result.output).toEqual({ count: 25 });
    expect(result.host).toMatchObject({ name: "Studio PC", specs: { name: "Studio PC", cores: 8, threads: 16 } });
    expect(assigned).toEqual([{ hostName: "Studio PC", threads: 16 }]);
  });

  it("queues a second job behind a busy single-slot host instead of falling back", async () => {
    host = await connectManualHost(port);
    client = openClient();
    await waitFor(
      () => client.getState().status === "connected" && (client.getState().snapshot?.hosts.length ?? 0) === 1,
      "client and host",
    );

    let localRuns = 0;
    const app = defineAtlasApp({
      id: "compute-lab",
      name: "Prime Sprint",
      tasks: {
        count: {
          action: "compute.primes",
          local: async () => {
            localRuns += 1;
            return { summary: "local", output: { count: 25 }, metrics: { computeMs: 1 } };
          },
        },
      },
    });
    const wrapped = new AtlasRuntime(client).wrap(app);

    const first = wrapped.run("count", { payload: { limit: 100 } });
    await waitFor(() => host?.runs.length === 1, "first host job");
    expect(host.runs[0]).toMatchObject({ jobId: expect.any(String), payload: { limit: 100 } });

    const second = wrapped.run("count", { payload: { limit: 200 } });
    await waitFor(
      () => client.getState().snapshot?.jobs.some((job) => job.status === "queued") ?? false,
      "second job queued",
    );
    expect(host.runs).toHaveLength(1);
    expect(localRuns).toBe(0);

    host.sendResult(host.runs[0]!.jobId, 5);
    const firstResult = await first;
    expect(firstResult).toMatchObject({ ranOn: "host", output: { count: 25 } });

    await waitFor(() => host?.runs.length === 2, "second host job");
    expect(host.runs[1]).toMatchObject({ payload: { limit: 200 } });
    host.sendResult(host.runs[1]!.jobId, 6);
    const secondResult = await second;

    expect(secondResult.ranOn).toBe("host");
    expect(secondResult.queueWaitMs).toBeGreaterThanOrEqual(0);
    expect(secondResult.host?.specs?.threads).toBe(16);
    expect(localRuns).toBe(0);
  });
});
