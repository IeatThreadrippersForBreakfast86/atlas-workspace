import type { KernelAction } from "../protocol";
import { applyImageEffect } from "./image";
import { countPrimes } from "./primes";
import type { KernelExecution, ProgressReporter } from "./types";

export type { KernelExecution, ProgressReporter } from "./types";
export { applyImageEffect } from "./image";
export { countPrimes, PRIME_LIMIT_DEFAULT, PRIME_LIMIT_MAX } from "./primes";

/**
 * The single kernel entry point used by both the Node worker and the browser
 * worker. Keeping both paths on the same functions makes local fallback match
 * host results exactly.
 */
export function runKernel(
  action: KernelAction,
  payload: Record<string, unknown>,
  binary?: Uint8Array,
  onProgress?: ProgressReporter,
): KernelExecution {
  switch (action) {
    case "image.effect": {
      if (!binary) throw new Error("Image work needs RGBA pixel data.");
      return applyImageEffect(binary, payload, onProgress);
    }
    case "compute.primes":
      return countPrimes(payload, onProgress);
    default:
      throw new Error(`Unsupported Atlas action: ${String(action)}`);
  }
}
