import { describe, expect, it } from "vitest";
import { runKernel } from "../src/kernels";
import { applyImageEffect } from "../src/kernels/image";
import { PRIME_LIMIT_MAX, countPrimes } from "../src/kernels/primes";

function solidImage(width: number, height: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = a;
  }
  return out;
}

function gradientImage(width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      out[i] = Math.round((x / Math.max(1, width - 1)) * 255);
      out[i + 1] = Math.round((y / Math.max(1, height - 1)) * 255);
      out[i + 2] = 140;
      out[i + 3] = (x + y) % 2 === 0 ? 255 : 180;
    }
  }
  return out;
}

describe("prime kernel", () => {
  it("counts small limits exactly", () => {
    const ten = countPrimes({ limit: 10 }).output;
    expect(ten).toMatchObject({ limit: 10, count: 4, lastPrime: 7, checksum: 17 });
    const hundred = countPrimes({ limit: 100 }).output;
    expect(hundred).toMatchObject({ count: 25, lastPrime: 97, checksum: 1060 });
    const two = countPrimes({ limit: 2 }).output;
    expect(two).toMatchObject({ count: 1, lastPrime: 2, checksum: 2 });
  });

  it("matches known values up to one million", () => {
    const result = countPrimes({ limit: 1_000_000 });
    expect(result.output).toMatchObject({
      count: 78_498,
      lastPrime: 999_983,
      checksum: 37_550_402_023,
    });
    expect(result.summary).toContain("78,498");
    expect(result.metrics.primes).toBe(78_498);
    expect(result.metrics.computeMs).toBeGreaterThanOrEqual(0);
  });

  it("reports monotonic progress and ends at 1", () => {
    const seen: number[] = [];
    countPrimes({ limit: 20_000 }, (progress) => seen.push(progress));
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.at(-1)).toBe(1);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    }
  });

  it("rejects invalid limits before allocation", () => {
    for (const limit of [1, 0, -5, 2.5, Number.NaN, Number.POSITIVE_INFINITY, PRIME_LIMIT_MAX + 1]) {
      expect(() => countPrimes({ limit })).toThrow(/Prime limit/);
    }
    expect(() => countPrimes({ limit: "100" })).toThrow(/Prime limit/);
    expect(() => countPrimes({})).toThrow(/Prime limit/);
  });
});

describe("image kernel", () => {
  const payload = { width: 8, height: 6, effect: "dusk", intensity: 80, seed: 7 };

  it("preserves alpha and returns original pixels at zero intensity", () => {
    const input = gradientImage(8, 6);
    const result = applyImageEffect(input, { ...payload, effect: "dusk", intensity: 0 });
    const output = result.binary!;
    expect(output).toHaveLength(input.length);
    expect([...output]).toEqual([...input]);
    for (let i = 3; i < output.length; i += 4) expect(output[i]).toBe(input[i]);
  });

  it("is deterministic for the same seed and changes pixels at full intensity", () => {
    const input = gradientImage(8, 6);
    const a = applyImageEffect(input, { ...payload, effect: "cyanotype", intensity: 100, seed: 3 });
    const b = applyImageEffect(input, { ...payload, effect: "cyanotype", intensity: 100, seed: 3 });
    expect([...a.binary!]).toEqual([...b.binary!]);
    let changed = 0;
    for (let i = 0; i < input.length; i += 4) {
      if (a.binary![i] !== input[i] || a.binary![i + 1] !== input[i + 1] || a.binary![i + 2] !== input[i + 2]) {
        changed++;
      }
    }
    expect(changed).toBeGreaterThan(20);
  });

  it("gives each effect a distinct look", () => {
    const input = solidImage(24, 16, 140, 118, 104);
    const dusk = applyImageEffect(input, { width: 24, height: 16, effect: "dusk", intensity: 100, seed: 1 });
    const noir = applyImageEffect(input, { width: 24, height: 16, effect: "noir", intensity: 100, seed: 1 });
    const cyan = applyImageEffect(input, { width: 24, height: 16, effect: "cyanotype", intensity: 100, seed: 1 });

    // Noir is near-neutral; cyanotype pushes blue above red.
    const center = (width: number, height: number) => (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const ni = center(24, 16);
    const noirSpread = Math.max(noir.binary![ni], noir.binary![ni + 1], noir.binary![ni + 2]) -
      Math.min(noir.binary![ni], noir.binary![ni + 1], noir.binary![ni + 2]);
    expect(noirSpread).toBeLessThan(30);
    expect(cyan.binary![ni + 2] - cyan.binary![ni]).toBeGreaterThan(40);
    const duskPixels = [...dusk.binary!];
    expect(duskPixels).not.toEqual([...noir.binary!]);
    expect(duskPixels).not.toEqual([...cyan.binary!]);
    expect(dusk.output.effectName).toBe("Golden hour");
    expect(noir.summary).toContain("0.00 megapixels");
    expect(dusk.output.intensity).toBe(100);
  });

  it("accepts Uint8ClampedArray input and reports progress", () => {
    const input = new Uint8ClampedArray(gradientImage(12, 9));
    const seen: number[] = [];
    const result = applyImageEffect(input, { width: 12, height: 9, effect: "dusk", intensity: 60 }, (p) => seen.push(p));
    expect(result.binary).toBeInstanceOf(Uint8Array);
    expect(seen[0]).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(1);
    expect(result.metrics.pixels).toBe(108);
    expect(result.metrics.passes).toBe(3);
    expect(applyImageEffect(input, { width: 12, height: 9, effect: "noir", intensity: 60 }).metrics.passes).toBe(2);
  });

  it("rejects bad dimensions, effects, intensity and buffer sizes", () => {
    const input = gradientImage(4, 4);
    expect(() => applyImageEffect(input, { ...payload, width: 0, height: 4 })).toThrow(/width/i);
    expect(() => applyImageEffect(input, { ...payload, width: 4, height: -1 })).toThrow(/height/i);
    expect(() => applyImageEffect(input, { ...payload, width: 4.5, height: 4 })).toThrow(/width/i);
    expect(() => applyImageEffect(input, { ...payload, width: 4097, height: 1 })).toThrow(/width/i);
    expect(() => applyImageEffect(input, { ...payload, width: 4000, height: 3001 })).toThrow(/too large/i);
    expect(() => applyImageEffect(input, { ...payload, effect: "sepia" })).toThrow(/effect/i);
    expect(() => applyImageEffect(input, { ...payload, intensity: "high" })).toThrow(/intensity/i);
    expect(() => applyImageEffect(new Uint8Array(10), payload)).toThrow(/bytes/i);
  });

  it("clamps intensity and defaults the seed", () => {
    const input = solidImage(4, 4, 100, 120, 140);
    const high = applyImageEffect(input, { width: 4, height: 4, effect: "noir", intensity: 500 });
    const clamped = applyImageEffect(input, { width: 4, height: 4, effect: "noir", intensity: 100 });
    expect(high.output.intensity).toBe(100);
    expect([...high.binary!]).toEqual([...clamped.binary!]);
    expect(high.output.seed).toBe(1);
  });
});

describe("kernel dispatch", () => {
  it("routes actions and rejects unknown ones", () => {
    const primes = runKernel("compute.primes", { limit: 30 });
    expect(primes.output.count).toBe(10);
    expect(() => runKernel("image.effect", { width: 2, height: 2, effect: "dusk", intensity: 50 })).toThrow(
      /needs RGBA/i,
    );
    expect(() => runKernel("compute.nope" as never, {})).toThrow(/Unsupported Atlas action/);
  });
});
