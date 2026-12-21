import type { KernelAction } from "../../src/protocol";
import { AtlasError, type LocalTaskContext, type LocalTaskResult } from "../../src/sdk";

/**
 * Run one kernel in a fresh browser worker. The caller's input buffer is copied
 * before transfer so the app can safely reuse or resend its source pixels.
 */
export function runLocally(
  action: KernelAction,
  payload: Record<string, unknown>,
  binary: Uint8Array | undefined,
  context: LocalTaskContext,
): Promise<LocalTaskResult> {
  return new Promise<LocalTaskResult>((resolve, reject) => {
    if (context.signal?.aborted) {
      reject(new AtlasError("CANCELLED", "The job was cancelled."));
      return;
    }

    const worker = new Worker(new URL("../workers/local.worker.ts", import.meta.url), {
      type: "module",
    });
    let settled = false;

    const cleanup = () => {
      context.signal?.removeEventListener("abort", onAbort);
      worker.onmessage = null;
      worker.onerror = null;
    };

    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    };

    const onAbort = () => {
      worker.terminate();
      finish(() => reject(new AtlasError("CANCELLED", "The job was cancelled.")));
    };
    context.signal?.addEventListener("abort", onAbort, { once: true });

    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as Record<string, unknown>;
      if (msg.type === "progress") {
        context.onProgress(
          typeof msg.progress === "number" ? msg.progress : 0,
          typeof msg.note === "string" ? msg.note : undefined,
        );
        return;
      }
      if (msg.type === "result") {
        finish(() => resolve(msg.result as LocalTaskResult));
        return;
      }
      if (msg.type === "error") {
        finish(() =>
          reject(new Error(typeof msg.message === "string" ? msg.message : "This device could not finish the job.")),
        );
      }
    };
    worker.onerror = (event) => {
      finish(() => reject(new Error(event.message || "The local worker failed.")));
    };

    const copy = binary ? new Uint8Array(binary) : undefined;
    try {
      worker.postMessage(
        { action, payload, binary: copy },
        copy ? [copy.buffer as ArrayBuffer] : [],
      );
    } catch (error) {
      worker.terminate();
      finish(() =>
        reject(error instanceof Error ? error : new Error("Could not start the local worker.")),
      );
    }
  });
}
