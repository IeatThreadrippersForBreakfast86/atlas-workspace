import { describe, expect, it } from "vitest";
import {
  LINK_GUIDE,
  assessLink,
  fitPhotoSize,
  formatMbps,
  hubSocketUrl,
  normalizeHubUrl,
  normalizeRoomCode,
  parseHubConfig,
  photoTransferSeconds,
} from "../src/lan";

describe("LAN hub address helpers", () => {
  it("turns typed LAN addresses into hub origins", () => {
    expect(normalizeHubUrl("192.168.1.20")).toBe("http://192.168.1.20:3000");
    expect(normalizeHubUrl("192.168.1.20:4000")).toBe("http://192.168.1.20:4000");
    expect(normalizeHubUrl("http://192.168.1.20")).toBe("http://192.168.1.20:3000");
    expect(normalizeHubUrl("http://192.168.1.20:80")).toBe("http://192.168.1.20");
    expect(normalizeHubUrl("  atlas.local:3000  ")).toBe("http://atlas.local:3000");
    expect(normalizeHubUrl("http://localhost")).toBe("http://localhost:3000");
    expect(normalizeHubUrl("ws://192.168.1.20:3000/ws")).toBe("http://192.168.1.20:3000");
    expect(normalizeHubUrl("https://atlas.example.com/hub?x=1#top")).toBe(
      "https://atlas.example.com",
    );
    expect(normalizeHubUrl("https://atlas.example.com:8443/path")).toBe(
      "https://atlas.example.com:8443",
    );
  });

  it("rejects addresses that cannot be an Atlas hub", () => {
    expect(() => normalizeHubUrl("")).toThrow(/Enter the hub address/);
    expect(() => normalizeHubUrl("192.168.1.20 3000")).toThrow(/spaces/);
    expect(() => normalizeHubUrl("ftp://192.168.1.20")).toThrow(/http/);
    expect(() => normalizeHubUrl("http://user:pass@192.168.1.20:3000")).toThrow(/password/);
    expect(() => normalizeHubUrl("http://192.168.1.20:notaport")).toThrow(/not valid/);
  });

  it("builds websocket URLs and validates stored configs", () => {
    expect(hubSocketUrl("192.168.1.20:4000")).toBe("ws://192.168.1.20:4000/ws");
    expect(hubSocketUrl("https://atlas.example.com")).toBe("wss://atlas.example.com/ws");
    expect(normalizeRoomCode(" ab-12 cd ")).toBe("AB12CD");
    expect(parseHubConfig({ url: "192.168.1.20:4000", room: "ab-12 cd" })).toEqual({
      url: "http://192.168.1.20:4000",
      room: "AB12CD",
    });
    expect(parseHubConfig({ url: "http://192.168.1.20:4000" })).toEqual({
      url: "http://192.168.1.20:4000",
    });
    expect(parseHubConfig({ url: "ftp://host" })).toBeNull();
    expect(parseHubConfig({ nope: true })).toBeNull();
  });
});

describe("LAN link speed grading", () => {
  it("grades for a 100 Mbps LAN: 90 Mbps measured is smooth and 50 Mbps is the minimum", () => {
    const fullLink = assessLink({ latencyMs: 1, downloadMbps: 94, uploadMbps: 92 });
    expect(fullLink).toMatchObject({ grade: "smooth", label: "Smooth", tone: "good", usableMbps: 92 });
    expect(fullLink.summary).toContain("100 Mbps link");
    expect(fullLink.photoRoundTripSec).toBeCloseTo(0.869565, 4);

    const edge = assessLink({ latencyMs: 2, downloadMbps: 90, uploadMbps: 90 });
    expect(edge).toMatchObject({ grade: "smooth", label: "Smooth" });

    const below = assessLink({ latencyMs: 2, downloadMbps: 100, uploadMbps: 89.9 });
    expect(below).toMatchObject({ grade: "ready", label: "Ready", usableMbps: 89.9 });
    expect(below.summary).toContain("below the 100 Mbps target");

    const ready = assessLink({ latencyMs: 5, downloadMbps: 80, uploadMbps: 50 });
    expect(ready).toMatchObject({ grade: "ready", label: "Ready", tone: "ok", usableMbps: 50 });
    expect(ready.summary).toContain("50 Mbps minimum");

    const slow = assessLink({ latencyMs: 5, downloadMbps: 100, uploadMbps: 20 });
    expect(slow).toMatchObject({ grade: "slow", label: "Slow", tone: "warn", usableMbps: 20 });
    expect(slow.summary).toContain("Below the 50 Mbps minimum");

    const poor = assessLink({ latencyMs: 5, downloadMbps: 19.9, uploadMbps: 100 });
    expect(poor).toMatchObject({ grade: "poor", label: "Too slow", tone: "bad", usableMbps: 19.9 });
    expect(LINK_GUIDE.targetMbps).toBe(100);
    expect(LINK_GUIDE.smoothMbps).toBe(90);
    expect(LINK_GUIDE.minMbps).toBe(50);
    expect(LINK_GUIDE.probeBytes).toBe(4 * 1024 * 1024);
  });

  it("fits photos inside the 100 Mbps budget and estimates transfers", () => {
    expect(LINK_GUIDE.maxPhotoEdge).toBe(1280);
    expect(LINK_GUIDE.maxPhotoPixels).toBe(1_250_000);
    expect(LINK_GUIDE.maxPhotoRoundTripBytes).toBe(10_000_000);

    expect(fitPhotoSize(1280, 960)).toEqual({ width: 1280, height: 960 });
    expect(fitPhotoSize(1280, 1280)).toEqual({ width: 1118, height: 1118 });
    expect(fitPhotoSize(4000, 3000)).toEqual({ width: 1280, height: 960 });
    expect(fitPhotoSize(3000, 4000)).toEqual({ width: 960, height: 1280 });
    expect(fitPhotoSize(600, 400)).toEqual({ width: 600, height: 400 });
    const square = fitPhotoSize(1280, 1280);
    expect(square.width * square.height).toBeLessThanOrEqual(LINK_GUIDE.maxPhotoPixels);

    expect(photoTransferSeconds(100)).toBeCloseTo(0.8, 5);
    expect(photoTransferSeconds(90)).toBeCloseTo(0.888889, 5);
    expect(photoTransferSeconds(50)).toBeCloseTo(1.6, 5);
    expect(photoTransferSeconds(50, false)).toBeCloseTo(0.8, 5);
    expect(photoTransferSeconds(0)).toBeGreaterThan(1000);
    expect(formatMbps(123.4)).toBe("123");
    expect(formatMbps(50)).toBe("50.0");
    expect(formatMbps(5.26)).toBe("5.26");
    expect(formatMbps(Number.NaN)).toBe("—");
  });
});
