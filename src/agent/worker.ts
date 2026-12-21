import { parentPort, workerData } from "node:worker_threads";
import { runKernel } from "../kernels";
import type { KernelAction } from "../protocol";

interface WorkerInput {
  action: KernelAction;
  payload: Record<string, unknown>;
  binary?: Uint8Array;
}

const port = parentPort;
if (!port) {
  throw new Error("Atlas worker must run inside a worker thread.");
}

const input = workerData as WorkerInput;

try {
  const result = runKernel(input.action, input.payload, input.binary, (progress, note) => {
    port.postMessage({ type: "progress", progress, note });
  });
  const transfer: ArrayBuffer[] = [];
  if (result.binary) transfer.push(result.binary.buffer as ArrayBuffer);
  port.postMessage({ type: "result", result }, transfer);
} catch (error) {
  port.postMessage({
    type: "error",
    message: error instanceof Error ? error.message : "The kernel failed.",
  });
}
