import { clampNumber, isImageEffect, type ImageEffect } from "../protocol";
import type { KernelExecution, ProgressReporter } from "./types";

const MAX_DIMENSION = 4096;
const MAX_PIXELS = 12_000_000;

const EFFECT_NAMES: Record<ImageEffect, string> = {
  dusk: "Golden hour",
  noir: "Noir film",
  cyanotype: "Cyanotype",
};

interface BlurField {
  data: Float32Array;
  width: number;
  height: number;
  factor: number;
}

function sCurve(value: number, k: number): number {
  const x = value <= 0 ? 0 : value >= 1 ? 1 : value;
  return x < 0.5 ? 0.5 * Math.pow(2 * x, k) : 1 - 0.5 * Math.pow(2 * (1 - x), k);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function grainAt(x: number, y: number, seed: number): number {
  let n =
    Math.imul(x + 1, 374761393) ^
    Math.imul(y + 1, 668265263) ^
    Math.imul(seed + 17, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = n ^ (n >>> 16);
  return ((n >>> 0) / 4294967295 - 0.5) * 2;
}

function downsampleLuma(
  luma: Float32Array,
  width: number,
  height: number,
  factor: number,
): { data: Float32Array; w: number; h: number } {
  const w = Math.ceil(width / factor);
  const h = Math.ceil(height / factor);
  const data = new Float32Array(w * h);
  const inv = 1 / (factor * factor);
  for (let sy = 0; sy < h; sy++) {
    const y0 = sy * factor;
    const y1 = Math.min(height, y0 + factor);
    for (let sx = 0; sx < w; sx++) {
      const x0 = sx * factor;
      const x1 = Math.min(width, x0 + factor);
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          sum += luma[row + x];
          count++;
        }
      }
      data[sy * w + sx] = count > 0 ? sum / count : sum * inv;
    }
  }
  return { data, w, h };
}

function boxBlurHorizontal(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number,
): void {
  const inv = 1 / (radius * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let x = -radius; x <= radius; x++) {
      const cx = x < 0 ? 0 : x >= w ? w - 1 : x;
      sum += src[row + cx];
    }
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum * inv;
      const addX = x + radius + 1;
      const remX = x - radius;
      sum += src[row + (addX >= w ? w - 1 : addX)];
      sum -= src[row + (remX <= 0 ? 0 : remX)];
    }
  }
}

function boxBlurVertical(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  radius: number,
): void {
  const inv = 1 / (radius * 2 + 1);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -radius; y <= radius; y++) {
      const cy = y < 0 ? 0 : y >= h ? h - 1 : y;
      sum += src[cy * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * inv;
      const addY = y + radius + 1;
      const remY = y - radius;
      sum += src[(addY >= h ? h - 1 : addY) * w + x];
      sum -= src[(remY <= 0 ? 0 : remY) * w + x];
    }
  }
}

/** Downsample luminance, run several box-blur passes and keep the small field for lookups. */
function buildBlurField(
  luma: Float32Array,
  width: number,
  height: number,
  factor: number,
  radius: number,
  passes: number,
): BlurField {
  const small = downsampleLuma(luma, width, height, factor);
  const current = small.data;
  const scratch = new Float32Array(current.length);
  for (let pass = 0; pass < passes; pass++) {
    // Horizontal writes into scratch, vertical reads scratch and writes back.
    boxBlurHorizontal(current, scratch, small.w, small.h, radius);
    boxBlurVertical(scratch, current, small.w, small.h, radius);
  }
  return { data: current, width: small.w, height: small.h, factor };
}

function sampleField(field: BlurField, x: number, y: number): number {
  const fxRaw = (x + 0.5) / field.factor - 0.5;
  const fyRaw = (y + 0.5) / field.factor - 0.5;
  const maxX = field.width - 1;
  const maxY = field.height - 1;
  const fx = fxRaw < 0 ? 0 : fxRaw > maxX ? maxX : fxRaw;
  const fy = fyRaw < 0 ? 0 : fyRaw > maxY ? maxY : fyRaw;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = x0 + 1 > maxX ? maxX : x0 + 1;
  const y1 = y0 + 1 > maxY ? maxY : y0 + 1;
  const tx = fx - x0;
  const ty = fy - y0;
  const row0 = y0 * field.width;
  const row1 = y1 * field.width;
  const top = field.data[row0 + x0] * (1 - tx) + field.data[row0 + x1] * tx;
  const bottom = field.data[row1 + x0] * (1 - tx) + field.data[row1 + x1] * tx;
  return top * (1 - ty) + bottom * ty;
}

const CYAN_STOPS: Array<[number, number, number, number]> = [
  [0.0, 0.015, 0.055, 0.15],
  [0.22, 0.03, 0.16, 0.34],
  [0.48, 0.08, 0.38, 0.61],
  [0.72, 0.34, 0.7, 0.84],
  [0.9, 0.76, 0.93, 0.95],
  [1.0, 0.95, 0.99, 0.985],
];

const CYAN_LUT_SIZE = 1024;
const CYAN_LUT = (() => {
  const lut = new Float32Array((CYAN_LUT_SIZE + 1) * 3);
  for (let i = 0; i <= CYAN_LUT_SIZE; i++) {
    const v = i / CYAN_LUT_SIZE;
    let a = CYAN_STOPS[0];
    let b = CYAN_STOPS[CYAN_STOPS.length - 1];
    for (let s = 0; s < CYAN_STOPS.length - 1; s++) {
      if (v >= CYAN_STOPS[s][0] && v <= CYAN_STOPS[s + 1][0]) {
        a = CYAN_STOPS[s];
        b = CYAN_STOPS[s + 1];
        break;
      }
    }
    const span = b[0] - a[0] || 1;
    const t = clamp01((v - a[0]) / span);
    lut[i * 3] = a[1] + (b[1] - a[1]) * t;
    lut[i * 3 + 1] = a[2] + (b[2] - a[2]) * t;
    lut[i * 3 + 2] = a[3] + (b[3] - a[3]) * t;
  }
  return lut;
})();

export function applyImageEffect(
  input: Uint8Array | Uint8ClampedArray,
  payload: Record<string, unknown>,
  onProgress?: ProgressReporter,
): KernelExecution {
  const startedAt = performance.now();
  const width = payload.width;
  const height = payload.height;
  const effect = payload.effect;
  const rawIntensity = payload.intensity;
  const seedValue = payload.seed;

  if (typeof width !== "number" || !Number.isInteger(width) || width < 1 || width > MAX_DIMENSION) {
    throw new Error(`Image width must be an integer from 1 to ${MAX_DIMENSION}.`);
  }
  if (typeof height !== "number" || !Number.isInteger(height) || height < 1 || height > MAX_DIMENSION) {
    throw new Error(`Image height must be an integer from 1 to ${MAX_DIMENSION}.`);
  }
  if (width * height > MAX_PIXELS) {
    throw new Error(`Image is too large. The limit is ${(MAX_PIXELS / 1_000_000).toFixed(0)} megapixels.`);
  }
  if (!isImageEffect(effect)) {
    throw new Error("Unknown image effect.");
  }
  if (typeof rawIntensity !== "number" || !Number.isFinite(rawIntensity)) {
    throw new Error("Image intensity must be a number.");
  }
  const intensity = clampNumber(rawIntensity, 0, 100);
  const seed = typeof seedValue === "number" && Number.isFinite(seedValue) ? Math.trunc(seedValue) : 1;
  const pixels = width * height;
  if (input.byteLength !== pixels * 4) {
    throw new Error(
      `Image buffer has ${input.byteLength} bytes, but ${width}x${height} RGBA needs ${pixels * 4}.`,
    );
  }

  const blend = intensity / 100;
  onProgress?.(0.04, "Reading pixels");

  const luma = new Float32Array(pixels);
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    luma[p] = (input[i] * 0.2126 + input[i + 1] * 0.7152 + input[i + 2] * 0.0722) / 255;
  }
  onProgress?.(0.12, "Measuring light");

  const needsBloom = effect === "dusk";
  const bloomField = needsBloom
    ? buildBlurField(
        luma,
        width,
        height,
        4,
        Math.max(3, Math.round(Math.min(width, height) / 150)),
        3,
      )
    : null;
  onProgress?.(0.34, needsBloom ? "Softening highlights" : "Reading edges");

  const fineField = buildBlurField(luma, width, height, 2, 2, 2);
  onProgress?.(0.46, "Reading edges");

  const output = new Uint8Array(input.byteLength);
  const grainAmount = effect === "noir" ? 0.021 : effect === "cyanotype" ? 0.012 : 0.009;
  let nextProgressRow = 0;

  for (let y = 0; y < height; y++) {
    const ny = ((y + 0.5) / height) * 2 - 1;
    for (let x = 0; x < width; x++) {
      const nx = ((x + 0.5) / width) * 2 - 1;
      const p = y * width + x;
      const i = p * 4;
      const r0 = input[i] / 255;
      const g0 = input[i + 1] / 255;
      const b0 = input[i + 2] / 255;
      const l = luma[p];
      const dist2 = (nx * nx + ny * ny) * 0.5;
      const vignetteMask = Math.pow(dist2, 1.15);
      const grain = grainAt(x, y, seed) * grainAmount;

      let r: number;
      let g: number;
      let b: number;

      if (effect === "dusk") {
        r = sCurve(r0, 1.26);
        g = sCurve(g0, 1.2);
        b = sCurve(b0, 1.14);
        const highlight = smoothstep(0.48, 1, l);
        const shadow = 1 - smoothstep(0.04, 0.52, l);
        const local = l - sampleField(fineField, x, y);
        r += highlight * 0.115 - shadow * 0.045 + local * 0.14;
        g += highlight * 0.04 + shadow * 0.012 + local * 0.1;
        b += -highlight * 0.1 + shadow * 0.085 + local * 0.06;

        const l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const saturation = 1.14;
        r = l2 + (r - l2) * saturation;
        g = l2 + (g - l2) * saturation;
        b = l2 + (b - l2) * saturation;

        const blurred = bloomField ? sampleField(bloomField, x, y) : 0;
        const glow = Math.pow(clamp01(blurred), 2.1) * 0.95;
        r += glow * 0.44 + grain * 1.05;
        g += glow * 0.26 + grain;
        b += glow * 0.08 + grain * 0.82;

        const vig = 1 - 0.44 * vignetteMask;
        r *= vig;
        g *= vig * 0.985;
        b *= vig * 0.965;
      } else if (effect === "noir") {
        let v = sCurve(l, 1.55);
        v += (l - sampleField(fineField, x, y)) * 0.62;
        const highlight = smoothstep(0.55, 1, v);
        const shadow = 1 - smoothstep(0, 0.45, v);
        r = v + highlight * 0.045 - shadow * 0.004;
        g = v + highlight * 0.02 - shadow * 0.006;
        b = v - highlight * 0.035 + shadow * 0.036;
        const vig = 1 - 0.52 * vignetteMask;
        r = r * vig + grain;
        g = g * vig + grain;
        b = b * vig + grain;
      } else {
        let v = l + (l - sampleField(fineField, x, y)) * 0.55;
        v = clamp01(sCurve(v, 1.44));
        const idx = Math.min(CYAN_LUT_SIZE, Math.round(v * CYAN_LUT_SIZE)) * 3;
        r = CYAN_LUT[idx];
        g = CYAN_LUT[idx + 1];
        b = CYAN_LUT[idx + 2];
        const vig = 1 - 0.32 * vignetteMask;
        r = r * vig + grain * 0.8;
        g = g * vig + grain;
        b = b * vig + grain * 0.9;
      }

      output[i] = Math.round(clamp01(r0 + (clamp01(r) - r0) * blend) * 255);
      output[i + 1] = Math.round(clamp01(g0 + (clamp01(g) - g0) * blend) * 255);
      output[i + 2] = Math.round(clamp01(b0 + (clamp01(b) - b0) * blend) * 255);
      output[i + 3] = input[i + 3];
    }

    if (y >= nextProgressRow) {
      onProgress?.(0.52 + 0.45 * ((y + 1) / height), "Grading pixels");
      nextProgressRow = y + Math.max(1, Math.floor(height / 8));
    }
  }

  onProgress?.(1, "Finishing");
  const computeMs = performance.now() - startedAt;
  return {
    output: {
      width,
      height,
      effect,
      effectName: EFFECT_NAMES[effect],
      intensity,
      seed,
      pixels,
    },
    binary: output,
    summary: `${EFFECT_NAMES[effect]} applied to ${(pixels / 1_000_000).toFixed(2)} megapixels.`,
    metrics: {
      computeMs,
      pixels,
      megapixels: Number((pixels / 1_000_000).toFixed(2)),
      passes: needsBloom ? 3 : 2,
    },
  };
}
