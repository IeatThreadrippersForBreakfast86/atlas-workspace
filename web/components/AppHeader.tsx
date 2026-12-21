import { ArrowLeft, Cpu, Image as ImageIcon, Sigma, Smartphone, Sparkles } from "lucide-react";
import type { AppId, HostView, KernelAction } from "../../src/protocol";
import type { Route } from "../lib/router";
import { formatMs } from "../lib/format";

interface AppHeaderProps {
  appId: AppId;
  action: KernelAction;
  subtitle: string;
  hosts: HostView[];
  navigate: (route: Route) => void;
}

export function AppHeader({ appId, action, subtitle, hosts, navigate }: AppHeaderProps) {
  const host = hosts[0];
  const isPixel = appId === "pixel-lab";

  return (
    <div className="app-header">
      <a
        className="back-link"
        href="#/apps"
        onClick={(event) => {
          event.preventDefault();
          navigate({ name: "apps" });
        }}
      >
        <ArrowLeft size={15} /> All apps
      </a>
      <div className="app-header__row">
        <div className="app-header__title">
          <span className={`app-icon app-icon--lg ${isPixel ? "app-icon--lime" : "app-icon--orange"}`}>
            {isPixel ? <ImageIcon size={21} /> : <Sigma size={21} />}
          </span>
          <div>
            <div className="app-header__name-row">
              <h1>{isPixel ? "Pixel Lab" : "Prime Sprint"}</h1>
              <span className="wrapped-pill">
                <Sparkles size={11} /> Wrapped by Atlas
              </span>
            </div>
            <p>
              <code>{action}</code> · {subtitle}
            </p>
          </div>
        </div>

        {host ? (
          <div className="host-pill host-pill--ready" title="The scheduler picks the least busy host">
            <span className="live-dot" />
            <Cpu size={15} />
            <div className="host-pill__text">
              <strong>{host.name}</strong>
              <span>
                {host.latencyMs !== null ? `${formatMs(host.latencyMs)} link` : "measuring link"} ·{" "}
                {host.threads} threads
              </span>
            </div>
          </div>
        ) : (
          <div className="host-pill host-pill--local">
            <Smartphone size={15} />
            <div className="host-pill__text">
              <strong>This device only</strong>
              <span>no host online · local worker</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
