import { describe, expect, it, vi } from "vitest";
import {
  AtlasError,
  AtlasRuntime,
  defineAtlasApp,
  type AtlasAppDefinition,
  type AtlasClient,
  type AtlasJobCallbacks,
  type AtlasJobOutcome,
  type AtlasJobRequest,
  type LocalTaskRunner,
} from "../src/sdk";
import type { HostView } from "../src/protocol";

function makeHost(overrides: Partial<HostView> = {}): HostView {
  const now = Date.now();
  return {
    id: "host_test01",
    name: "Studio PC",
    platform: "linux",
    arch: "x64",
    cpuModel: "Test CPU",
    cores: 8,
    threads: 16,
    memoryBytes: 16 * 1024 ** 3,
    runtime: "Node.js",
    nodeVersion: "v24.0.0",
    maxJobs: 2,
    apps: ["pixel-lab", "compute-lab"],
    actions: ["image.effect", "compute.primes"],
    load: { activeJobs: 0, cpuPercent: 5, freeMemoryBytes: 8 * 1024 ** 3 },
    latencyMs: 2,
    connectedAt: now,
    lastSeen: now,
    ...overrides,
  };
}

function fakeClient(options: {
  hosts?: HostView[];
  submitJob?: (request: AtlasJobRequest, callbacks?: AtlasJobCallbacks) => Promise<AtlasJobOutcome>;
} = {}) {
  const hosts = options.hosts ?? [];
  const submitJob = vi.fn(
    options.submitJob ??
      (async (request: AtlasJobRequest): Promise<AtlasJobOutcome> => ({
        jobId: "job_host0001",
        ranOn: "host",
        host: { id: "host_test01", name: "Studio PC", latencyMs: 2 },
        summary: `host ran ${request.action}`,
        metrics: { computeMs: 12 },
        output: { ok: true },
        computeMs: 12,
        totalMs: 30,
        queueWaitMs: 0,
        transportMs: 18,
      })),
  );
  return {
    client: {
      hostsFor: vi.fn(() => hosts),
      submitJob,
    } as unknown as AtlasClient,
    submitJob,
  };
}

const localRunner: LocalTaskRunner = vi.fn(async (payload, binary, context) => {
  context.onProgress(0.5, "half");
  context.onProgress(1, "done");
  return {
    summary: "local ran",
    output: { local: true, input: payload.limit ?? null },
    ...(binary ? { binary } : {}),
    metrics: { computeMs: 4 },
  };
});

const app: AtlasAppDefinition = defineAtlasApp({
  id: "compute-lab",
  name: "Prime Sprint",
  tasks: {
    primes: { action: "compute.primes", local: localRunner },
    hostOnly: { action: "compute.primes" },
  },
});

describe("AtlasRuntime", () => {
  it("runs on a host when one is available", async () => {
    const { client, submitJob } = fakeClient({ hosts: [makeHost()] });
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    const onAssigned = vi.fn();
    const result = await wrapped.run("primes", { payload: { limit: 100 }, onAssigned });
    expect(result.ranOn).toBe("host");
    expect(result.host).toEqual({ id: "host_test01", name: "Studio PC", latencyMs: 2 });
    expect(result.summary).toBe("host ran compute.primes");
    expect(result.computeMs).toBe(12);
    expect(result.transportMs).toBe(18);
    expect(result.jobId).toBe("job_host0001");
    expect(submitJob).toHaveBeenCalledTimes(1);
    expect(localRunner).not.toHaveBeenCalled();
  });

  it("falls back to the local runner when no host is online", async () => {
    const { client, submitJob } = fakeClient();
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    const onFallback = vi.fn();
    const progress: number[] = [];
    const result = await wrapped.run("primes", {
      payload: { limit: 100 },
      onFallback,
      onProgress: (p) => progress.push(p),
    });
    expect(result.ranOn).toBe("local");
    expect(result.fallbackReason).toBe("NO_HOST");
    expect(result.output).toEqual({ local: true, input: 100 });
    expect(result.computeMs).toBe(4);
    expect(result.transportMs).toBeGreaterThanOrEqual(0);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback.mock.calls[0][0]).toBeInstanceOf(AtlasError);
    expect(progress).toEqual([0.5, 1]);
    expect(submitJob).not.toHaveBeenCalled();
  });

  it("requires a host when prefer is host, and refuses local-only tasks without a runner", async () => {
    const { client } = fakeClient();
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    await expect(wrapped.run("primes", { payload: {}, prefer: "host" })).rejects.toMatchObject({ code: "NO_HOST" });
    await expect(wrapped.run("hostOnly", { payload: {} })).rejects.toMatchObject({ code: "NO_HOST" });
    await expect(wrapped.run("primes", { payload: {}, prefer: "local" })).resolves.toMatchObject({ ranOn: "local" });
  });

  it("falls back after a host failure during auto mode", async () => {
    const submitJob = vi.fn(async () => {
      throw new AtlasError("HOST_DISCONNECTED", "The computer went offline.");
    });
    const { client } = fakeClient({ hosts: [makeHost()], submitJob });
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    const result = await wrapped.run("primes", { payload: { limit: 50 } });
    expect(submitJob).toHaveBeenCalledTimes(1);
    expect(result.ranOn).toBe("local");
    expect(result.fallbackReason).toBe("HOST_DISCONNECTED");
  });

  it("does not fall back for host rejections that are not transient", async () => {
    const submitJob = vi.fn(async () => {
      throw new AtlasError("BAD_JOB", "The hub rejected this job.");
    });
    const { client } = fakeClient({ hosts: [makeHost()], submitJob });
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    await expect(wrapped.run("primes", { payload: {} })).rejects.toMatchObject({ code: "BAD_JOB" });
  });

  it("respects prefer local, host preference, signals and callbacks", async () => {
    const { client, submitJob } = fakeClient({ hosts: [makeHost()] });
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    const local = await wrapped.run("primes", { payload: { limit: 10 }, prefer: "local" });
    expect(local.ranOn).toBe("local");
    expect(submitJob).not.toHaveBeenCalled();

    const assigned = vi.fn();
    const progress = vi.fn();
    const host = await wrapped.run("primes", {
      payload: { limit: 10 },
      preferHostId: "host_test01",
      signal: new AbortController().signal,
      onAssigned: assigned,
      onProgress: progress,
    });
    expect(host.ranOn).toBe("host");
    const request = submitJob.mock.calls[0][0] as AtlasJobRequest;
    expect(request.preferHostId).toBe("host_test01");
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(typeof (submitJob.mock.calls[0] as unknown[])[1]).toBe("object");

    const controller = new AbortController();
    controller.abort();
    await expect(wrapped.run("primes", { payload: {}, signal: controller.signal })).rejects.toMatchObject({
      code: "CANCELLED",
    });
  });

  it("returns binary data and reports a missing task", async () => {
    const binary = new Uint8Array([1, 2, 3, 4]);
    const submitJob = vi.fn(
      async (request: AtlasJobRequest, _callbacks?: AtlasJobCallbacks): Promise<AtlasJobOutcome> => ({
        jobId: "job_img00001",
        ranOn: "host",
        host: { id: "host_test01", name: "Studio PC", latencyMs: 1 },
        summary: "pixels",
        metrics: { computeMs: 20 },
        output: { pixels: 1 },
        binary: request.binary,
        computeMs: 20,
        totalMs: 45,
        queueWaitMs: 0,
        transportMs: 25,
      }),
    );
    const { client } = fakeClient({ hosts: [makeHost()], submitJob });
    const runtime = new AtlasRuntime(client);
    const wrapped = runtime.wrap(app);
    const result = await wrapped.run("primes", { payload: {}, binary });
    expect(result.binary).toEqual(binary);
    expect(result.ranOn).toBe("host");
    await expect(wrapped.run("nope", { payload: {} })).rejects.toMatchObject({ code: "UNKNOWN_TASK" });
    expect(defineAtlasApp(app)).toBe(app);
  });
});
