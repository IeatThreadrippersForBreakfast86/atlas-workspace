"use strict";

/**
 * Atlas desktop shell for Windows and Linux (Electron).
 *
 * Serves the built web UI on a loopback address, the same way the Android
 * WebView serves it from http://localhost. This keeps the pairing flow,
 * localStorage and plain ws:// LAN connections identical to the phone app.
 */

const { app, BrowserWindow, shell } = require("electron");
const path = require("node:path");
const { startStaticServer } = require("./static-server.cjs");

// Packaged builds get the UI from resources/web (extraResources); running from
// source uses the Vite build in ../dist/web.
const WEB_DIR = app.isPackaged
  ? path.join(process.resourcesPath, "web")
  : path.resolve(__dirname, "..", "dist", "web");
const APP_URL_QUERY = "?app=1";

let mainWindow = null;
let staticServer = null;

async function createWindow() {
  if (!staticServer) staticServer = await startStaticServer({ webDir: WEB_DIR });
  const port = staticServer.address().port;
  const appOrigin = `http://127.0.0.1:${port}`;

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 900,
    minHeight: 620,
    show: false,
    title: "Atlas",
    backgroundColor: "#0e1212",
    autoHideMenuBar: true,
    icon: path.join(__dirname, "icon.png"),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow?.show());

  // The UI is a local app. Open repository links in the system browser and
  // never let the window navigate away from the bundled UI.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin !== appOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`${appOrigin}/${APP_URL_QUERY}`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    createWindow().catch((error) => {
      console.error("Atlas failed to start:", error);
      app.quit();
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow().catch((error) => console.error("Atlas failed to open:", error));
      }
    });
  });

  app.on("window-all-closed", () => {
    staticServer?.close();
    staticServer = null;
    if (process.platform !== "darwin") app.quit();
  });
}
