import { describe, expect, it } from "vitest";
import {
  LINK_GUIDE,
  assessLink,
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
  it("grades on the slower direction with a 50 Mbps minimum and 100 Mbps target", () => {
    const smooth = assessLink({ latencyMs: 3, downloadMbps: 240, uploadMbps: 120 });
    expect(smooth).toMatchObject({ grade: "smooth", label: "Smooth", tone: "good", usableMbps: 120 });

    const ready = assessLink({ latencyMs: 5, downloadMbps: 80, uploadMbps: 50 });
    expect(ready).toMatchObject({ grade: "ready", label: "Ready", tone: "ok", usableMbps: 50 });
    expect(ready.summary).toContain("50 Mbps minimum");

    const slow = assessLink({ latencyMs: 5, downloadMbps: 100, uploadMbps: 20 });
    expect(slow).toMatchObject({ grade: "slow", label: "Slow", tone: "warn", usableMbps: 20 });
    expect(slow.summary).toContain("Below the 50 Mbps minimum");

    const poor = assessLink({ latencyMs: 5, downloadMbps: 19.9, uploadMbps: 100 });
    expect(poor).toMatchObject({ grade: "poor", label: "Too slow", tone: "bad", usableMbps: 19.9 });
    expect(LINK_GUIDE.minMbps).toBe(50);
    expect(LINK_GUIDE.recommendedMbps).toBe(100);
  });

  it("estimates raw photo round trips and formats speeds for the UI", () => {
    expect(LINK_GUIDE.maxPhotoRoundTripBytes).toBe(13_107_200);
    expect(photoTransferSeconds(50)).toBeCloseTo(2.097152, 5);
    expect(photoTransferSeconds(50, false)).toBeCloseTo(1.048576, 5);
    expect(photoTransferSeconds(0)).toBeGreaterThan(1000);
    expect(formatMbps(123.4)).toBe("123");
    expect(formatMbps(50)).toBe("50.0");
    expect(formatMbps(5.26)).toBe("5.26");
    expect(formatMbps(Number.NaN)).toBe("—");
  });
});
