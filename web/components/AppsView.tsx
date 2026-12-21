import type { MouseEvent as ReactMouseEvent } from "react";
import {
  ArrowUpRight,
  Check,
  Code2,
  Cpu,
  Image as ImageIcon,
  Layers,
  Sigma,
  Smartphone,
  Sparkles,
  Terminal,
  WandSparkles,
} from "lucide-react";
import type { Route } from "../lib/router";
import { isPrime, numberSequence } from "../lib/primes";

export function AppsView({ navigate }: { navigate: (route: Route) => void }) {
  const go = (route: Route) => (event: ReactMouseEvent) => {
    event.preventDefault();
    navigate(route);
  };

  return (
    <div className="page page--apps">
      <header className="page-head">
        <span className="eyebrow">App shelf</span>
        <h1 className="page-head__title">
          Two working apps. <span className="serif-accent">One wrapping pattern.</span>
        </h1>
        <p className="page-head__lead">
          Each app is a normal web interface plus one declared compute task. Atlas keeps the
          interface on your screen and sends the task to a host that can run it.
        </p>
      </header>

      <div className="shelf-grid">
        <article className="shelf-card">
          <div className="app-card__art app-card__art--pixel shelf-card__art">
            <img className="app-card__img" src="./sample-lake.svg" alt="" />
            <img
              className="app-card__img app-card__img--treated"
              src="./sample-lake.svg"
              alt=""
              aria-hidden="true"
            />
            <span className="app-card__split" aria-hidden="true" />
            <span className="app-card__tag app-card__tag--left">Original</span>
            <span className="app-card__tag app-card__tag--right">Dusk</span>
            <span className="app-card__badge">
              <WandSparkles size={12} /> image.effect
            </span>
          </div>
          <div className="shelf-card__body">
            <div className="shelf-card__title">
              <span className="app-icon app-icon--lime">
                <ImageIcon size={19} />
              </span>
              <div>
                <h2>Pixel Lab</h2>
                <span className="mono-tag">Photo finishing</span>
              </div>
            </div>
            <p>
              Pick a look, drag the intensity, and compare the result with the original. The photo
              is decoded and displayed on the device in your hand. The pixel math runs on a host.
            </p>
            <ul className="tick-list">
              <li>
                <Check size={15} /> File picker, before/after slider and downloads stay local
              </li>
              <li>
                <Check size={15} /> Golden hour, Noir film and Cyanotype in one shared kernel
              </li>
              <li>
                <Check size={15} /> Raw RGBA crosses the LAN in one binary frame, sized for 100 Mbps
              </li>
            </ul>
            <div className="shelf-card__foot">
              <a
                className="btn btn--primary"
                href="#/app/pixel-lab"
                onClick={go({ name: "app", appId: "pixel-lab" })}
              >
                Open Pixel Lab <ArrowUpRight size={16} />
              </a>
              <span className="shelf-card__meta">1 image job · local fallback</span>
            </div>
          </div>
        </article>

        <article className="shelf-card">
          <div className="app-card__art app-card__art--prime shelf-card__art">
            <div className="prime-field" aria-hidden="true">
              {numberSequence(2, 65).map((value) => (
                <span key={value} className={isPrime(value) ? "is-prime" : ""}>
                  {value}
                </span>
              ))}
            </div>
            <div className="prime-art__readout">
              <span>RACE · HOST VS DEVICE</span>
              <strong>970,704</strong>
            </div>
            <span className="app-card__badge">
              <Sigma size={12} /> compute.primes
            </span>
          </div>
          <div className="shelf-card__body">
            <div className="shelf-card__title">
              <span className="app-icon app-icon--orange">
                <Sigma size={19} />
              </span>
              <div>
                <h2>Prime Sprint</h2>
                <span className="mono-tag">Compute benchmark</span>
              </div>
            </div>
            <p>
              Count every prime up to 50 million. Run it on your computer, on this device, or race
              both at once. The counts always match, so the timing is easy to trust.
            </p>
            <ul className="tick-list">
              <li>
                <Check size={15} /> Same deterministic kernel on the host and in a browser worker
              </li>
              <li>
                <Check size={15} /> Live progress, elapsed time and throughput on both sides
              </li>
              <li>
                <Check size={15} /> Separate compute time from network handoff time
              </li>
            </ul>
            <div className="shelf-card__foot">
              <a
                className="btn btn--primary"
                href="#/app/compute-lab"
                onClick={go({ name: "app", appId: "compute-lab" })}
              >
                Open Prime Sprint <ArrowUpRight size={16} />
              </a>
              <span className="shelf-card__meta">No binary data · tiny payload</span>
            </div>
          </div>
        </article>
      </div>

      <section className="builder">
        <div className="builder__copy">
          <span className="eyebrow">
            <Code2 size={13} /> For builders
          </span>
          <h2>
            Wrap a task once. <span className="serif-accent">Atlas finds the metal.</span>
          </h2>
          <p>
            A wrapped app declares its interface work and its compute work. The host advertises the
            kernels it can run. The hub picks the least busy host and streams progress back to the
            screen.
          </p>
          <div className="builder__steps">
            <div className="builder-step">
              <span className="builder-step__num">01</span>
              <span className="builder-step__icon">
                <Layers size={17} />
              </span>
              <div>
                <strong>Declare</strong>
                <p>
                  Use <code>defineAtlasApp</code> to map a task name to a kernel action and an
                  optional local fallback.
                </p>
              </div>
            </div>
            <div className="builder-step">
              <span className="builder-step__num">02</span>
              <span className="builder-step__icon">
                <Sparkles size={17} />
              </span>
              <div>
                <strong>Wrap</strong>
                <p>
                  <code>runtime.wrap(app)</code> gives you a runner. It sends the job to a host and
                  moves binary data over the same link.
                </p>
              </div>
            </div>
            <div className="builder-step">
              <span className="builder-step__num">03</span>
              <span className="builder-step__icon">
                <Smartphone size={17} />
              </span>
              <div>
                <strong>Run</strong>
                <p>
                  Call <code>run(task, {"{ payload, binary }"})</code>. You get the result, the
                  runner used, and compute and handoff timings.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="builder__code">
          <div className="code-window code-window--large">
            <div className="code-window__bar">
              <i />
              <i />
              <i />
              <span>my-app.ts</span>
            </div>
            <pre>
              <span className="c-dim">import</span> {"{"} defineAtlasApp, AtlasClient, AtlasRuntime {"}"}{"\n"}
              {"  "}<span className="c-dim">from</span> <span className="c-string">"./src/sdk"</span>;{"\n"}
              {"\n"}
              <span className="c-dim">const</span> notes = <span className="c-accent">defineAtlasApp</span>({"{"}{"\n"}
              {"  "}id: <span className="c-string">"pixel-lab"</span>,{"\n"}
              {"  "}name: <span className="c-string">"Pixel Lab"</span>,{"\n"}
              {"  "}tasks: {"{"}{"\n"}
              {"    "}transform: {"{"}{"\n"}
              {"      "}action: <span className="c-string">"image.effect"</span>,{"\n"}
              {"      "}local: runInBrowserWorker, <span className="c-comment">// optional</span>{"\n"}
              {"    "},{"\n"}
              {"  "},{"\n"}
              {"}"});{"\n"}
              {"\n"}
              <span className="c-dim">const</span> client = <span className="c-accent">new</span> AtlasClient({"{"}{"\n"}
              {"  "}url: <span className="c-string">`ws://${"{"}location.host{"}"}/ws`</span>,{"\n"}
              {"  "}client: {"{"} name: <span className="c-string">"My phone"</span>, kind: <span className="c-string">"phone"</span> {"}"},{"\n"}
              {"}"});{"\n"}
              <span className="c-dim">const</span> studio = <span className="c-accent">new</span> AtlasRuntime(client).<span className="c-accent">wrap</span>(notes);{"\n"}
              {"\n"}
              <span className="c-dim">const</span> result = <span className="c-accent">await</span> studio.<span className="c-accent">run</span>(<span className="c-string">"transform"</span>, {"{"}{"\n"}
              {"  "}payload: {"{"} effect: <span className="c-string">"dusk"</span>, intensity: 80 {"}"},{"\n"}
              {"  "}binary: sourcePixels,{"\n"}
              {"}"});{"\n"}
              <span className="c-comment">{"// result.ranOn → \"host\" | \"local\""}</span>
            </pre>
          </div>
          <div className="builder__foot">
            <span>
              <Cpu size={14} /> SDK included in <code>src/sdk</code> and <code>src/kernels</code>
            </span>
            <a
              className="link-more"
              href="https://github.com/IeatThreadrippersForBreakfast86/atlas-workspace#build-an-app"
              target="_blank"
              rel="noreferrer"
            >
              Read the guide <ArrowUpRight size={14} />
            </a>
          </div>
          <div className="builder__note">
            <Terminal size={15} />
            <p>
              Add a kernel in <code>src/kernels</code>, advertise it in the agent, then declare it
              in an app. The hub, scheduler and wrapper need no changes.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
