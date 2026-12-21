import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ChevronsLeftRight,
  Cpu,
  Download,
  Image as ImageIcon,
  LoaderCircle,
  RefreshCw,
  Smartphone,
  Upload,
  WandSparkles,
} from "lucide-react";
import {
  IMAGE_EFFECTS,
  type HostView,
  type ImageEffect,
} from "../../src/protocol";
import { AtlasError } from "../../src/sdk";
import { useAtlas } from "../lib/atlas-context";
import { formatBytes, formatMs } from "../lib/format";
import type { Route } from "../lib/router";
import { useToast } from "../lib/toast";
import { AppHeader } from "./AppHeader";

interface ImageLabProps {
  hosts: HostView[];
  navigate: (route: Route) => void;
}

interface ImageSource {
  width: number;
  height: number;
  pixels: Uint8Array;
  name: string;
}

interface ImageResult {
  ranOn: "host" | "local";
  hostName?: string;
  hostLatencyMs: number | null;
  computeMs: number;
  totalMs: number;
  transportMs: number;
  bytesIn: number;
  bytesOut: number;
  summary: string;
  jobId?: string;
  fallbackReason?: string;
}

interface ProgressState {
  value: number;
  note: string;
}

const MAX_UPLOAD_DIMENSION = 1280;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function ImageLab({ hosts, navigate }: ImageLabProps) {
  const { pixelLab, client } = useAtlas();
  const notify = useToast();
  const [source, setSource] = useState<ImageSource | null>(null);
  const [sourceLoading, setSourceLoading] = useState(true);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [effect, setEffect] = useState<ImageEffect>("dusk");
  const [intensity, setIntensity] = useState(80);
  const [compare, setCompare] = useState(52);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ProgressState>({ value: 0, note: "Waking Atlas" });
  const [result, setResult] = useState<ImageResult | null>(null);
  const [hasOutput, setHasOutput] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assignedHost, setAssignedHost] = useState<string | null>(null);
  const [fallbackNote, setFallbackNote] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const originalCanvasRef = useRef<HTMLCanvasElement>(null);
  const outputCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);
  const dragRef = useRef(false);
  const mountedRef = useRef(true);

  const onlineHosts = client.hostsFor("pixel-lab", "image.effect");
  const activeHost = onlineHosts[0];
  const busyHostName = assignedHost ?? activeHost?.name ?? "this device";

  const loadSource = useCallback(
    async (input: { url?: string; file?: File; name: string }) => {
      setSourceError(null);
      setSourceLoading(true);
      try {
        let drawable: ImageBitmap | HTMLImageElement;
        let naturalWidth = 0;
        let naturalHeight = 0;

        if (input.file) {
          const bitmap = await createImageBitmap(input.file);
          drawable = bitmap;
          naturalWidth = bitmap.width;
          naturalHeight = bitmap.height;
        } else {
          const image = new Image();
          image.decoding = "async";
          image.src = input.url ?? "./sample-lake.svg";
          await image.decode();
          drawable = image;
          naturalWidth = image.naturalWidth;
          naturalHeight = image.naturalHeight;
        }
        if (naturalWidth < 1 || naturalHeight < 1) throw new Error("That image has no pixels.");

        const scale = Math.min(1, MAX_UPLOAD_DIMENSION / Math.max(naturalWidth, naturalHeight));
        const outWidth = Math.max(1, Math.round(naturalWidth * scale));
        const outHeight = Math.max(1, Math.round(naturalHeight * scale));
        const scratch = document.createElement("canvas");
        scratch.width = outWidth;
        scratch.height = outHeight;
        const ctx = scratch.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("This browser cannot read image pixels.");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(drawable, 0, 0, outWidth, outHeight);
        if ("close" in drawable && typeof drawable.close === "function") drawable.close();
        const imageData = ctx.getImageData(0, 0, outWidth, outHeight);
        const pixels = new Uint8Array(imageData.data.byteLength);
        pixels.set(imageData.data);

        abortRef.current?.abort();
        runSeqRef.current += 1;
        if (!mountedRef.current) return;
        setHasOutput(false);
        setResult(null);
        setError(null);
        setFallbackNote(null);
        setAssignedHost(null);
        setBusy(false);
        setProgress({ value: 0, note: "Waking Atlas" });
        setCompare(52);
        setSource({ width: outWidth, height: outHeight, pixels, name: input.name });
      } catch (err) {
        if (!mountedRef.current) return;
        const message =
          err instanceof Error ? err.message : "Atlas could not open that image. Try a PNG or JPEG.";
        setSourceError(message);
        notify(message);
      } finally {
        if (mountedRef.current) setSourceLoading(false);
      }
    },
    [notify],
  );

  // Load the built-in sample once.
  useEffect(() => {
    mountedRef.current = true;
    void loadSource({ url: "./sample-lake.svg", name: "Sample · Alpine lake" });
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      runSeqRef.current += 1;
    };
  }, [loadSource]);

  // Draw the untouched source pixels on the base canvas.
  useEffect(() => {
    if (!source) return;
    const canvas = originalCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const pixels = new Uint8ClampedArray(source.pixels.byteLength);
    pixels.set(source.pixels);
    ctx.putImageData(new ImageData(pixels, source.width, source.height), 0, 0);
  }, [source]);

  const runJob = useCallback(async () => {
    if (!source) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++runSeqRef.current;

    setBusy(true);
    setError(null);
    setFallbackNote(null);
    setAssignedHost(null);
    setProgress({ value: 0.01, note: "Waking Atlas" });

    try {
      const res = await pixelLab.run("transform", {
        payload: {
          width: source.width,
          height: source.height,
          effect,
          intensity,
          seed: 23,
        },
        binary: source.pixels,
        prefer: "auto",
        signal: controller.signal,
        onAssigned: (info) => {
          if (seq !== runSeqRef.current) return;
          setAssignedHost(info.hostName);
          setProgress({ value: 0.04, note: `Handed to ${info.hostName}` });
        },
        onProgress: (value, note) => {
          if (seq !== runSeqRef.current) return;
          setProgress({ value: Math.max(0.04, value), note: note ?? "Processing" });
        },
        onFallback: (reason) => {
          if (seq !== runSeqRef.current) return;
          setAssignedHost(null);
          setFallbackNote(reason.message);
        },
      });
      if (seq !== runSeqRef.current || controller.signal.aborted) return;
      if (!res.binary) throw new Error("The result did not include image pixels.");

      const canvas = outputCanvasRef.current;
      if (!canvas) throw new Error("The output canvas is not ready.");
      const width = Number(res.output.width) || source.width;
      const height = Number(res.output.height) || source.height;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser cannot draw the result.");
      const pixels = new Uint8ClampedArray(res.binary.byteLength);
      pixels.set(res.binary);
      ctx.putImageData(new ImageData(pixels, width, height), 0, 0);

      if (!mountedRef.current || seq !== runSeqRef.current) return;
      setHasOutput(true);
      setProgress({ value: 1, note: "Finishing" });
      setResult({
        ranOn: res.ranOn,
        ...(res.host ? { hostName: res.host.name } : {}),
        hostLatencyMs: res.host?.latencyMs ?? null,
        computeMs: res.computeMs,
        totalMs: res.totalMs,
        transportMs: res.transportMs,
        bytesIn: source.pixels.byteLength,
        bytesOut: res.binary.byteLength,
        summary: res.summary,
        ...(res.jobId ? { jobId: res.jobId } : {}),
        ...(res.fallbackReason ? { fallbackReason: res.fallbackReason } : {}),
      });
    } catch (err) {
      if (controller.signal.aborted || (err instanceof AtlasError && err.code === "CANCELLED")) return;
      if (seq !== runSeqRef.current || !mountedRef.current) return;
      setError(err instanceof Error ? err.message : "The job could not finish. Try again.");
    } finally {
      if (seq === runSeqRef.current && mountedRef.current) setBusy(false);
    }
  }, [pixelLab, source, effect, intensity]);

  // Auto-run shortly after a control or source changes.
  useEffect(() => {
    if (!source) return;
    const timer = setTimeout(() => {
      void runJob();
    }, 360);
    return () => clearTimeout(timer);
  }, [source, effect, intensity, runJob]);

  const onFileChosen = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      notify("Choose an image file, such as PNG or JPEG.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      notify("That image is larger than 25 MB.");
      return;
    }
    await loadSource({ file, name: file.name });
  };

  const useSample = () => {
    void loadSource({ url: "./sample-lake.svg", name: "Sample · Alpine lake" });
  };

  const compareFromClientX = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const percent = ((clientX - rect.left) / rect.width) * 100;
    setCompare(Math.min(100, Math.max(0, Math.round(percent))));
  };

  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!hasOutput) return;
    dragRef.current = true;
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is optional.
    }
    compareFromClientX(event.clientX);
  };

  const onStagePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    compareFromClientX(event.clientX);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = false;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be gone.
    }
  };

  const saveResult = () => {
    const canvas = outputCanvasRef.current;
    if (!canvas || !hasOutput) return;
    canvas.toBlob((blob) => {
      if (!blob) {
        notify("Could not save the image.");
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `atlas-pixel-lab-${effect}.png`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
      notify("Image saved to downloads");
    }, "image/png");
  };

  const percent = Math.round(Math.min(1, Math.max(0, progress.value)) * 100);
  const resultHostLabel =
    result?.ranOn === "host" ? (result.hostName ?? "Compute host") : "This device";

  return (
    <div className="page page--app">
      <AppHeader
        appId="pixel-lab"
        action="image.effect"
        subtitle="Photo finishing that leaves the original on your phone."
        hosts={hosts}
        navigate={navigate}
      />

      <div className="studio">
        <section className="studio__stage-column">
          <div
            ref={stageRef}
            className={`stage${dragging ? " stage--dragging" : ""}${hasOutput ? " stage--comparable" : ""}`}
            onPointerDown={onStagePointerDown}
            onPointerMove={onStagePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {source ? (
              <>
                <canvas
                  ref={originalCanvasRef}
                  width={source.width}
                  height={source.height}
                  className="stage__canvas stage__canvas--base"
                  aria-label={`Original image: ${source.name}`}
                />
                <canvas
                  ref={outputCanvasRef}
                  width={source.width}
                  height={source.height}
                  className="stage__canvas stage__canvas--result"
                  style={{ clipPath: `inset(0 ${100 - compare}% 0 0)` }}
                  aria-label="Processed image"
                />
                {hasOutput ? (
                  <>
                    <span className="stage__tag stage__tag--left">
                      {result?.ranOn === "host" ? (
                        <Cpu size={12} />
                      ) : (
                        <Smartphone size={12} />
                      )}
                      Result · {resultHostLabel}
                    </span>
                    <span className="stage__tag stage__tag--right">Original</span>
                    <div
                      className="compare-line"
                      style={{ left: `${compare}%` }}
                      aria-hidden="true"
                    >
                      <span className="compare-knob">
                        <ChevronsLeftRight size={16} />
                      </span>
                    </div>
                  </>
                ) : null}
              </>
            ) : (
              <div className="stage__empty">
                {sourceError ? (
                  <>
                    <ImageIcon size={28} />
                    <strong>Could not open the image</strong>
                    <span>{sourceError}</span>
                    <button type="button" className="btn btn--outline btn--sm" onClick={useSample}>
                      <RefreshCw size={14} /> Try the sample again
                    </button>
                  </>
                ) : (
                  <>
                    <LoaderCircle size={26} className="spin" />
                    <strong>Loading the sample photo…</strong>
                    <span>In a moment, the pixels go to your computer.</span>
                  </>
                )}
              </div>
            )}

            {busy && source ? (
              <>
                <div className="stage__busy">
                  <LoaderCircle size={15} className="spin" />
                  <span>{progress.note}</span>
                  <strong>{percent}%</strong>
                </div>
                <div className="stage__progress">
                  <span style={{ width: `${percent}%` }} />
                </div>
              </>
            ) : null}

            {source ? (
              <span className="stage__size">
                {source.width} × {source.height} px
              </span>
            ) : null}
          </div>

          <div className="compare-bar">
            <span className="compare-bar__label">Result</span>
            <input
              type="range"
              min={0}
              max={100}
              value={compare}
              disabled={!hasOutput}
              onChange={(event) => setCompare(Number(event.target.value))}
              aria-label="Compare result with original"
            />
            <span className="compare-bar__label">Original</span>
            <button
              type="button"
              className="btn btn--ghost btn--sm compare-bar__save"
              disabled={!hasOutput}
              onClick={saveResult}
            >
              <Download size={14} /> Save PNG
            </button>
          </div>
          <p className="studio__tip">
            <ChevronsLeftRight size={13} /> Drag across the image to compare. A new job starts by
            itself when you change the look.
          </p>
        </section>

        <aside className="studio__panel">
          <div className="studio-panel__block">
            <span className="eyebrow">Finishing room</span>
            <h2>Choose a look</h2>
            <div className="effect-list" role="group" aria-label="Image effect">
              {IMAGE_EFFECTS.map((item) => {
                const active = effect === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`effect-option${active ? " effect-option--active" : ""}`}
                    aria-pressed={active}
                    onClick={() => setEffect(item.id)}
                  >
                    <span className={`effect-swatch effect-swatch--${item.id}`} aria-hidden="true" />
                    <span className="effect-option__text">
                      <strong>{item.name}</strong>
                      <small>{item.blurb}</small>
                    </span>
                    <span className="effect-option__check" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="studio-panel__block">
            <div className="control-head">
              <label htmlFor="intensity">Intensity</label>
              <output htmlFor="intensity">{intensity}%</output>
            </div>
            <input
              id="intensity"
              className="range range--lime"
              type="range"
              min={0}
              max={100}
              step={1}
              value={intensity}
              onChange={(event) => setIntensity(Number(event.target.value))}
            />
            <div className="range-ends">
              <span>Subtle</span>
              <span>Full strength</span>
            </div>
          </div>

          <div className="studio-panel__block">
            <div className="control-head">
              <span className="control-head__label">Source</span>
              <span className="control-head__value">
                {source ? `${source.width}×${source.height}` : "—"}
              </span>
            </div>
            <div className="source-row">
              <button
                type="button"
                className="btn btn--outline btn--sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={14} /> Upload photo
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={useSample}
                disabled={sourceLoading}
              >
                <ImageIcon size={14} /> Use sample
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={(event) => void onFileChosen(event)}
                tabIndex={-1}
              />
            </div>
            <p className="source-name">
              {source ? `${source.name} · ${formatBytes(source.pixels.byteLength)} raw RGBA` : "No image loaded"}
            </p>
          </div>

          <button
            type="button"
            className="btn btn--primary btn--lg btn--block"
            disabled={!source || busy}
            onClick={() => void runJob()}
          >
            {busy ? (
              <>
                <LoaderCircle size={17} className="spin" />
                Processing on {busyHostName}… {percent}%
              </>
            ) : (
              <>
                <WandSparkles size={17} />
                {activeHost ? `Process on ${activeHost.name}` : "Process on this device"}
              </>
            )}
          </button>
          {!busy && source ? (
            <p className="studio__auto-note">Auto-runs on change. Click to run again now.</p>
          ) : null}

          {error ? (
            <div className="inline-alert" role="alert">
              <strong>The job did not finish.</strong>
              <span>{error}</span>
              <button type="button" className="text-btn" onClick={() => void runJob()}>
                <RefreshCw size={13} /> Try again
              </button>
            </div>
          ) : null}

          <div className="result-card">
            <div className="result-card__head">
              <span className={`result-card__icon${result?.ranOn === "host" ? " result-card__icon--host" : ""}`}>
                {result?.ranOn === "host" ? <Cpu size={18} /> : <Smartphone size={18} />}
              </span>
              <div>
                <span className="eyebrow">Where it ran</span>
                <strong>{result ? resultHostLabel : activeHost ? activeHost.name : "This device"}</strong>
                <small>
                  {busy && !result
                    ? `Handing the job to ${busyHostName}…`
                    : result?.ranOn === "host"
                      ? `Offloaded over the local link${result.hostLatencyMs !== null ? ` · ${formatMs(result.hostLatencyMs)} away` : ""}`
                      : result
                        ? (fallbackNote ?? (result.fallbackReason ? "No host was free, so this device did the work." : "Ran in a local worker on this device."))
                        : activeHost
                          ? "The job will run on this host."
                          : "No host online. The job runs here instead."}
                </small>
              </div>
            </div>

            {result ? (
              <>
                <div className="result-metrics">
                  <div>
                    <span>Compute</span>
                    <strong>{formatMs(result.computeMs)}</strong>
                  </div>
                  <div>
                    <span>Handoff</span>
                    <strong>{formatMs(result.transportMs)}</strong>
                  </div>
                  <div>
                    <span>Round trip</span>
                    <strong>{formatMs(result.totalMs)}</strong>
                  </div>
                  <div>
                    <span>Image data</span>
                    <strong>{formatBytes(result.bytesIn + result.bytesOut)}</strong>
                  </div>
                </div>
                <p className="result-card__summary">
                  {result.summary}
                  {result.jobId ? <code>{result.jobId}</code> : null}
                </p>
              </>
            ) : (
              <p className="result-card__placeholder">
                First render starts by itself. The compute time, handoff time and data moved will
                show up here.
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
