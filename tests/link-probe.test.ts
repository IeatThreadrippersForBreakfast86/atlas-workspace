import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAtlasServer, type AtlasServer } from "../src/server/app";
import {
  LINK_PROBE_BYTES,
  LinkProbeError,
  assessLink,
  measureHubLink,
} from "../src/sdk";

describe("hub link probe", () => {
  let atlas: AtlasServer;
  let port: number;

  beforeEach(async () => {
    atlas = createAtlasServer({
      port: 0,
      host: "127.0.0.1",
      roomCode: "LINKROOM",
      webDir: null,
      logger: null,
    });
    port = (await atlas.start()).port;
  });

  afterEach(async () => {
    await atlas.close();
  });

  it("measures reply time and both transfer directions against a real hub", async () => {
    const stages: string[] = [];
    const sample = await measureHubLink(`http://127.0.0.1:${port}`, {
      timeoutMs: 5000,
      onProgress: (progress) => stages.push(progress.stage),
    });
    expect(sample.bytes).toBe(LINK_PROBE_BYTES);
    expect(sample.latencyMs).toBeGreaterThanOrEqual(0);
    expect(sample.downloadMs).toBeGreaterThan(0);
    expect(sample.uploadMs).toBeGreaterThan(0);
    expect(sample.downloadMbps).toBeGreaterThan(0);
    expect(sample.uploadMbps).toBeGreaterThan(0);
    expect(stages).toEqual(["latency", "download", "upload"]);
    expect(sample.checkedAt).toBeLessThanOrEqual(Date.now());

    const assessment = assessLink(sample);
    expect(["smooth", "ready", "slow", "poor"]).toContain(assessment.grade);
    expect(assessment.usableMbps).toBe(Math.min(sample.downloadMbps, sample.uploadMbps));
  });

  it("reports unreachable or invalid hub addresses", async () => {
    await expect(measureHubLink("http://127.0.0.1:1", { timeoutMs: 3000 })).rejects.toMatchObject({
      code: "HUB_UNREACHABLE",
    });
    await expect(measureHubLink("not-a-url")).rejects.toBeInstanceOf(LinkProbeError);
    await expect(measureHubLink("not-a-url")).rejects.toMatchObject({ code: "BAD_URL" });
  });
});
