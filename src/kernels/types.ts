export type ProgressReporter = (progress: number, note?: string) => void;

export interface KernelExecution {
  output: Record<string, unknown>;
  binary?: Uint8Array;
  summary: string;
  metrics: { computeMs: number; [key: string]: number };
}
