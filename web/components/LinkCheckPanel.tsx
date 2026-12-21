import { useEffect, useRef, useState } from "react";
import { CircleAlert, Gauge, LoaderCircle, Radio, RefreshCw } from "lucide-react";
import {
  LINK_GUIDE,
  LinkProbeError,
  assessLink,
  formatMbps,
  measureHubLink,
  type LinkAssessment,
  type LinkProbeStage,
} from "../../src/sdk";
import { useAtlas } from "../lib/atlas-context";
import { formatMs } from "../lib/format";

interface LinkResult extends LinkAssessment {
  latencyMs: number;
  downloadMbps: number;
  uploadMbps: number;
  bytes: number;
}

const STAGE_NOTE: Record<LinkProbeStage, string> = {
  latency: "Checking reply time…",
  download: "Testing download from the hub…",
  upload: "Testing upload to the hub…",
};

const TONE_PILL: Record<LinkAssessment["tone"], string> = {
  good: "pill--lime",
  ok: "pill--blue",
  warn: "pill--orange",
  bad: "pill--red",
};

/**
 * Measures this screen's link to the hub and explains whether it is fast enough
 * for photo jobs. Runs only when the user presses the button.
 */
export function LinkCheckPanel() {
  const { appMode, hubUrl, hubBaseUrl, hubInfo, clearHub } = useAtlas();
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<LinkProbeStage | null>(null);
  const [result, setResult] = useState<LinkResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checkedBase, setCheckedBase] = useState(hubBaseUrl);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // A new hub means the old measurement no longer applies.
  useEffect(() => {
    if (checkedBase === hubBaseUrl) return;
    setCheckedBase(hubBaseUrl);
    setResult(null);
    setError(null);
    setStage(null);
  }, [checkedBase, hubBaseUrl]);

  const run = async () => {
    if (busy || !hubBaseUrl) return;
    setBusy(true);
    setError(null);
    setStage("latency");
    try {
      const sample = await measureHubLink(hubBaseUrl, {
        onProgress: (progress) => {
          if (aliveRef.current) setStage(progress.stage);
        },
      });
      if (!aliveRef.current) return;
      setResult({ ...sample, ...assessLink(sample) });
    } catch (cause) {
      if (!aliveRef.current) return;
      setError(
        cause instanceof LinkProbeError || cause instanceof Error
          ? cause.message
          : "The link check did not finish. Try again.",
      );
    } finally {
      if (aliveRef.current) {
        setStage(null);
        setBusy(false);
      }
    }
  };

  const photoSeconds = result ? result.photoRoundTripSec.toFixed(1) : null;

  return (
    <section className="link-panel" aria-labelledby="link-panel-title">
      <div className="link-panel__copy">
        <span className="eyebrow">
          <Gauge size={13} /> Link check
        </span>
        <h2 id="link-panel-title">Check the link to the hub.</h2>
        <p>
          Photo jobs send raw pixels both ways over your local network. This check moves 4 MiB
          down and 4 MiB up, then grades the slower direction. Use the measured speed, not the
          number in Wi-Fi settings.
        </p>
        <div className="link-guide">
          <div className="link-guide__item">
            <strong>{LINK_GUIDE.targetMbps} Mbps LAN</strong>
            <span>design target ({LINK_GUIDE.smoothMbps} Mbps+ measured)</span>
          </div>
          <div className="link-guide__item">
            <strong>1 s photo budget</strong>
            <span>largest photo: 10 MB round trip</span>
          </div>
          <div className="link-guide__item">
            <strong>Local only</strong>
            <span>no internet connection is used</span>
          </div>
        </div>

        {appMode && hubUrl ? (
          <div className="link-hub-row">
            <div>
              <span className="eyebrow">Connected hub</span>
              <code>{hubUrl}</code>
              {hubInfo ? (
                <small>
                  {hubInfo.name} hub v{hubInfo.version} · protocol {hubInfo.protocol}
                </small>
              ) : null}
            </div>
            <button type="button" className="text-btn" onClick={clearHub}>
              Change hub
            </button>
          </div>
        ) : null}
      </div>

      <div className="link-panel__side">
        {result ? (
          <>
            <div className="link-result__head">
              <span className="eyebrow">Measured link</span>
              <span className={`pill ${TONE_PILL[result.tone]}`}>{result.label}</span>
            </div>
            <div className="link-result__speed">
              <strong>{formatMbps(result.usableMbps)}</strong>
              <span>Mbps usable</span>
            </div>
            <p className="link-result__summary">{result.summary}</p>
            <dl className="link-result__stats">
              <div>
                <dt>Reply time</dt>
                <dd>{formatMs(result.latencyMs)}</dd>
              </div>
              <div>
                <dt>Download</dt>
                <dd>{formatMbps(result.downloadMbps)} Mbps</dd>
              </div>
              <div>
                <dt>Upload</dt>
                <dd>{formatMbps(result.uploadMbps)} Mbps</dd>
              </div>
              <div>
                <dt>Photo round trip</dt>
                <dd>~{photoSeconds} s</dd>
              </div>
            </dl>
            <p className="link-result__advice">{result.advice}</p>
          </>
        ) : (
          <div className="link-result__empty">
            <span className="link-result__icon">
              <Radio size={18} />
            </span>
            <strong>{busy ? (stage ? STAGE_NOTE[stage] : "Starting the check…") : "Not measured yet."}</strong>
            <p>
              {busy
                ? "Stay on this page for a moment. The check takes about a second on a good link."
                : `Built for a ${LINK_GUIDE.targetMbps} Mbps local link. ${LINK_GUIDE.smoothMbps} Mbps or more measured is smooth; ${LINK_GUIDE.minMbps} Mbps is the minimum for photo jobs.`}
            </p>
          </div>
        )}

        {error ? (
          <div className="inline-alert link-alert" role="alert">
            <CircleAlert size={15} />
            <div>
              <strong>The link check did not finish.</strong>
              <span>{error}</span>
            </div>
          </div>
        ) : null}

        <button
          type="button"
          className="btn btn--primary btn--sm link-panel__button"
          onClick={() => void run()}
          disabled={busy || !hubBaseUrl}
        >
          {busy ? (
            <>
              <LoaderCircle size={14} className="spin" /> Checking…
            </>
          ) : (
            <>
              <RefreshCw size={14} /> {result ? "Check again" : "Check link"}
            </>
          )}
        </button>
        <p className="link-panel__foot">
          A slow result is usually the Wi-Fi band, distance or interference. The largest photo moves
          10 MB round trip at most; Prime Sprint sends no image data. Atlas keeps all job data on
          your LAN and needs no internet connection.
        </p>
      </div>
    </section>
  );
}
