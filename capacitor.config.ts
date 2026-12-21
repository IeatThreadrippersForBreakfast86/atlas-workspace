import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Native shell for the Atlas phone app.
 *
 * The app is a LAN client: it loads the built UI from inside the app and
 * connects to a hub on the local network. Android uses the http scheme so the
 * WebView can open plain ws:// and http:// LAN addresses without mixed-content
 * blocks. Use this build only on a trusted network.
 */
const config: CapacitorConfig = {
  appId: "dev.atlas.workspace",
  appName: "Atlas",
  webDir: "dist/web",
  server: {
    androidScheme: "http",
    cleartext: true,
  },
};

export default config;
