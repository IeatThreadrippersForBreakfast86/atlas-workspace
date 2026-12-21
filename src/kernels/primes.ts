import type { KernelExecution, ProgressReporter } from "./types";

export const PRIME_LIMIT_MAX = 60_000_000;
export const PRIME_LIMIT_DEFAULT = 15_000_000;

function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}

/**
 * Count primes up to and including `limit` with a byte sieve. Returns a sum
 * alongside the count so callers can verify a remote result.
 */
export function countPrimes(payload: Record<string, unknown>, onProgress?: ProgressReporter): KernelExecution {
  const startedAt = performance.now();
  const rawLimit = payload.limit;
  if (
    typeof rawLimit !== "number" ||
    !Number.isFinite(rawLimit) ||
    !Number.isInteger(rawLimit) ||
    rawLimit < 2 ||
    rawLimit > PRIME_LIMIT_MAX
  ) {
    throw new Error(`Prime limit must be an integer from 2 to ${formatCount(PRIME_LIMIT_MAX)}.`);
  }
  const limit = rawLimit;
  onProgress?.(0.02, "Allocating sieve");

  const sieve = new Uint8Array(limit + 1);
  sieve[0] = 1;
  if (limit >= 1) sieve[1] = 1;

  const root = Math.floor(Math.sqrt(limit));
  onProgress?.(0.05, "Marking multiples");

  for (let p = 2; p <= root; p++) {
    if (sieve[p] === 0) {
      const start = p * p;
      for (let multiple = start; multiple <= limit; multiple += p) {
        sieve[multiple] = 1;
      }
      if (p < 32 || p % 96 === 0) {
        onProgress?.(0.05 + 0.8 * (p / root), "Marking multiples");
      }
    }
  }

  onProgress?.(0.87, "Counting primes");
  let count = 0;
  let lastPrime = 0;
  let sum = 0;
  const reportEvery = Math.max(1, Math.floor(limit / 16));
  for (let n = 2; n <= limit; n++) {
    if (sieve[n] === 0) {
      count++;
      lastPrime = n;
      sum += n;
    }
    if (n % reportEvery === 0) {
      onProgress?.(0.87 + 0.12 * (n / limit), "Counting primes");
    }
  }

  onProgress?.(1, "Finishing");
  const computeMs = performance.now() - startedAt;
  return {
    output: {
      limit,
      count,
      lastPrime,
      checksum: sum,
    },
    summary: `Found ${formatCount(count)} primes up to ${formatCount(limit)}.`,
    metrics: {
      computeMs,
      limit,
      primes: count,
      throughputPerSec: computeMs > 0 ? Math.round(limit / (computeMs / 1000)) : 0,
      checksum: sum,
    },
  };
}
