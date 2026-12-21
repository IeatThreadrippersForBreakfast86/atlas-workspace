import { describe, expect, it } from "vitest";
import {
  PROTOCOL_VERSION,
  AtlasProtocolError,
  actionMatchesApp,
  decodeBinaryFrame,
  encodeBinaryFrame,
  formatBytes,
  hostSupports,
  isAppId,
  isClientKind,
  isImageEffect,
  isKernelAction,
  isValidHostSpecs,
  newId,
  shortCode,
  type HostSpecs,
} from "../src/protocol";

const validSpecs: HostSpecs = {
  name: "Studio PC",
  platform: "linux",
  arch: "x64",
  cpuModel: "Test CPU",
  cores: 8,
  threads: 16,
  memoryBytes: 16 * 1024 ** 3,
  gpu: "Test GPU",
  runtime: "Node.js",
  nodeVersion: "v24.0.0",
  maxJobs: 2,
};

describe("binary frames", () => {
  it("round-trips a header and body", () => {
    const body = new Uint8Array([0, 1, 2, 250, 255]);
    const frame = encodeBinaryFrame({ jobId: "job_abc123", purpose: "input" }, body);
    const decoded = decodeBinaryFrame(frame);
    expect(decoded.header).toEqual({ jobId: "job_abc123", purpose: "input", bytes: 5 });
    expect([...decoded.body]).toEqual([...body]);
  });

  it("accepts an ArrayBuffer and keeps offsets from typed-array views", () => {
    const body = new Uint8Array([9, 8, 7, 6]);
    const frame = encodeBinaryFrame({ jobId: "job_view01", purpose: "output" }, body);
    const padded = new Uint8Array(frame.byteLength + 4);
    padded.set(frame, 4);
    const view = padded.subarray(4);
    const decoded = decodeBinaryFrame(view);
    expect([...decoded.body]).toEqual([9, 8, 7, 6]);
    expect(decodeBinaryFrame(frame.buffer as ArrayBuffer).header.jobId).toBe("job_view01");
  });

  it("rejects a short frame, bad magic and unsupported versions", () => {
    expect(() => decodeBinaryFrame(new Uint8Array(4))).toThrow(AtlasProtocolError);
    const frame = encodeBinaryFrame({ jobId: "job_bad001", purpose: "input" }, new Uint8Array([1]));
    const badMagic = frame.slice();
    badMagic[0] = 0x00;
    expect(() => decodeBinaryFrame(badMagic)).toThrow(/magic/i);
    const badVersion = frame.slice();
    badVersion[4] = 2;
    expect(() => decodeBinaryFrame(badVersion)).toThrow(/version/i);
  });

  it("rejects malformed headers and size mismatches", () => {
    const frame = encodeBinaryFrame({ jobId: "job_bad002", purpose: "input" }, new Uint8Array([1, 2, 3]));
    const truncated = frame.slice(0, 14);
    expect(() => decodeBinaryFrame(truncated)).toThrow(/truncated|length/i);

    const wrongSize = frame.slice();
    const view = new DataView(wrongSize.buffer);
    // Change the JSON header's "bytes" value by rebuilding the frame with a shorter body.
    const headerLen = view.getUint32(8, true);
    const headerText = new TextDecoder().decode(wrongSize.subarray(12, 12 + headerLen));
    const replaced = headerText.replace('"bytes":3', '"bytes":4');
    const replacedBytes = new TextEncoder().encode(replaced);
    const rebuilt = new Uint8Array(12 + replacedBytes.byteLength + 3);
    rebuilt.set(wrongSize.subarray(0, 12));
    rebuilt.set(replacedBytes, 12);
    rebuilt.set([1, 2, 3], 12 + replacedBytes.byteLength);
    new DataView(rebuilt.buffer).setUint32(8, replacedBytes.byteLength, true);
    expect(() => decodeBinaryFrame(rebuilt)).toThrow(/length does not match/i);
  });
});

describe("guards and helpers", () => {
  it("recognizes catalog values", () => {
    expect(isAppId("pixel-lab")).toBe(true);
    expect(isAppId("unknown")).toBe(false);
    expect(isKernelAction("compute.primes")).toBe(true);
    expect(isKernelAction("image.resize")).toBe(false);
    expect(isImageEffect("noir")).toBe(true);
    expect(isImageEffect("sepia")).toBe(false);
    expect(isClientKind("phone")).toBe(true);
    expect(isClientKind("watch")).toBe(false);
    expect(PROTOCOL_VERSION).toBe(1);
  });

  it("matches apps to actions and checks host capability", () => {
    expect(actionMatchesApp("pixel-lab", "image.effect")).toBe(true);
    expect(actionMatchesApp("pixel-lab", "compute.primes")).toBe(false);
    expect(hostSupports({ apps: ["pixel-lab"], actions: ["image.effect"] }, "pixel-lab", "image.effect")).toBe(
      true,
    );
    expect(
      hostSupports({ apps: ["pixel-lab"], actions: ["image.effect"] }, "compute-lab", "compute.primes"),
    ).toBe(false);
  });

  it("validates host specs", () => {
    expect(isValidHostSpecs(validSpecs)).toBe(true);
    expect(isValidHostSpecs({ ...validSpecs, gpu: undefined })).toBe(true);
    expect(isValidHostSpecs({ ...validSpecs, name: "" })).toBe(false);
    expect(isValidHostSpecs({ ...validSpecs, threads: 0 })).toBe(false);
    expect(isValidHostSpecs({ ...validSpecs, maxJobs: 99 })).toBe(false);
    expect(isValidHostSpecs({ ...validSpecs, memoryBytes: Number.NaN })).toBe(false);
    expect(isValidHostSpecs(null)).toBe(false);
  });

  it("formats bytes, ids and room codes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.0 GB");
    expect(formatBytes(-1)).toBe("—");
    expect(newId("job")).toMatch(/^job_[a-z0-9]{8}$/i);
    const code = shortCode(6);
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    expect(shortCode(8)).toHaveLength(8);
  });
});
