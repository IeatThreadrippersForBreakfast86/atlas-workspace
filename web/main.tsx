import { createRoot } from "react-dom/client";
import "@fontsource-variable/manrope";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import "./styles.css";
import App from "./App";
import { AtlasProvider } from "./lib/atlas-context";
import { ToastProvider } from "./lib/toast";

const container = document.getElementById("root");
if (!container) throw new Error("Atlas could not find its root element.");

createRoot(container).render(
  <ToastProvider>
    <AtlasProvider>
      <App />
    </AtlasProvider>
  </ToastProvider>,
);
