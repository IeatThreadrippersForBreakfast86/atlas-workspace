import { runKernel } from "../../src/kernels";
import type { KernelAction } from "../../src/protocol";

interface LocalRequest {
  action: KernelAction;
  payload: Record<string, unknown>;
  binary?: Uint8Array;
}

// Vite runs this file as a module worker. Keep the typing local so the worker
// compiles with the same tsconfig as the DOM code.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LocalRequest>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  close: () => void;
};

scope.onmessage = (event: MessageEvent<LocalRequest>) => {
  const { action, payload, binary } = event.data;
  try {
    const result = runKernel(action, payload, binary, (progress, note) => {
      scope.postMessage({ type: "progress", progress, note });
    });
    const transfer: Transferable[] = [];
    if (result.binary) transfer.push(result.binary.buffer as ArrayBuffer);
    scope.postMessage({ type: "result", result }, transfer);
  } catch (error) {
    scope.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "This device could not finish the job.",
    });
  } finally {
    scope.close();
  }
};
