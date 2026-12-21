import { Worker } from "node:worker_threads";
import type { KernelExecution } from "../kernels";
import type { KernelAction } from "../protocol";

export interface RunnerJob {
  jobId: string;
  action: KernelAction;
  payload: Record<string, unknown>;
  binary?: Uint8Array;
  timeoutMs: number;
}

export interface RunnerCallbacks {
  onProgress: (progress: number, note?: string) => void;
  onResult: (result: KernelExecution) => void;
  onError: (code: string, message: string) => void;
}

interface ActiveJob {
  worker: Worker;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Runs each compute job in a fresh worker thread. A dedicated thread gives
 * each job its own memory ceiling, keeps the agent responsive, and makes
 * cancellation a clean terminate().
 */
export class JobRunner {
  private readonly active = new Map<string, ActiveJob>();
  private readonly workerUrl: URL;

  constructor(workerUrl: URL = new URL("./worker.js", import.meta.url)) {
    this.workerUrl = workerUrl;
  }

  get activeCount(): number {
    return this.active.size;
  }

  has(jobId: string): boolean {
    return this.active.has(jobId);
  }

  run(job: RunnerJob, callbacks: RunnerCallbacks): boolean {
    if (this.active.has(job.jobId)) return true;

    const transfer: ArrayBuffer[] = [];
    let binary: Uint8Array | undefined;
    if (job.binary) {
      // Copy so the transfer owns a standalone buffer, then hand it to the worker.
      binary = new Uint8Array(job.binary);
      transfer.push(binary.buffer as ArrayBuffer);
    }

    const worker = new Worker(this.workerUrl, {
      workerData: {
        action: job.action,
        payload: job.payload,
        binary,
      },
      transferList: transfer,
      resourceLimits: {
        maxOldGenerationSizeMb: 512,
        maxYoungGenerationSizeMb: 64,
        stackSizeMb: 4,
      },
    });

    const entry: ActiveJob = {
      worker,
      timer: setTimeout(() => {
        if (this.active.get(job.jobId) !== entry) return;
        this.cancel(job.jobId);
        callbacks.onError("TIMEOUT", "The job ran past its time limit.");
      }, Math.max(1000, job.timeoutMs) + 5000),
    };
    entry.timer.unref?.();
    this.active.set(job.jobId, entry);

    worker.on("message", (message: unknown) => {
      if (this.active.get(job.jobId) !== entry) return;
      if (typeof message !== "object" || message === null) return;
      const msg = message as Record<string, unknown>;
      if (msg.type === "progress") {
        const progress = typeof msg.progress === "number" ? msg.progress : 0;
        const note = typeof msg.note === "string" ? msg.note : undefined;
        callbacks.onProgress(Math.min(1, Math.max(0, progress)), note);
        return;
      }
      if (msg.type === "result") {
        const result = msg.result as KernelExecution;
        if (
          !result ||
          typeof result !== "object" ||
          typeof result.summary !== "string" ||
          typeof result.metrics?.computeMs !== "number" ||
          typeof result.output !== "object"
        ) {
          this.cleanup(job.jobId, entry);
          callbacks.onError("BAD_RESULT", "The worker returned an invalid result.");
          return;
        }
        this.cleanup(job.jobId, entry);
        callbacks.onResult(result);
        return;
      }
      if (msg.type === "error") {
        this.cleanup(job.jobId, entry);
        callbacks.onError(
          "KERNEL_ERROR",
          typeof msg.message === "string" ? msg.message : "The kernel failed.",
        );
      }
    });

    worker.on("error", (error) => {
      if (this.active.get(job.jobId) !== entry) return;
      this.cleanup(job.jobId, entry);
      const message = error instanceof Error ? error.message : "The worker crashed.";
      callbacks.onError(
        /memory/i.test(message) ? "OUT_OF_MEMORY" : "WORKER_ERROR",
        message,
      );
    });

    worker.on("exit", (code) => {
      if (this.active.get(job.jobId) !== entry) return;
      this.cleanup(job.jobId, entry);
      callbacks.onError("WORKER_EXITED", `The worker stopped before it returned a result (code ${code}).`);
    });

    return true;
  }

  cancel(jobId: string): boolean {
    const entry = this.active.get(jobId);
    if (!entry) return false;
    this.cleanup(jobId, entry);
    void entry.worker.terminate();
    return true;
  }

  cancelAll(): void {
    for (const [jobId, entry] of [...this.active.entries()]) {
      this.cleanup(jobId, entry);
      void entry.worker.terminate();
    }
  }

  private cleanup(jobId: string, entry: ActiveJob): void {
    if (this.active.get(jobId) === entry) {
      this.active.delete(jobId);
      clearTimeout(entry.timer);
    }
  }
}
