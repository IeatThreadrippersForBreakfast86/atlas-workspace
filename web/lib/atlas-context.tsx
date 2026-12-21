import { Capacitor } from "@capacitor/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  PROTOCOL_VERSION,
  type ClientKind,
  type RoomSnapshot,
} from "../../src/protocol";
import {
  AtlasClient,
  AtlasRuntime,
  defineAtlasApp,
  hubSocketUrl,
  normalizeHubUrl,
  normalizeRoomCode,
  parseHubConfig,
  type AtlasClientState,
  type HubConfig,
  type WrappedAtlasApp,
} from "../../src/sdk";
import { runLocally } from "./local-runtime";

const pixelLabDefinition = defineAtlasApp({
  id: "pixel-lab",
  name: "Pixel Lab",
  description: "Photo finishing with a real host kernel and a local fallback.",
  tasks: {
    transform: {
      action: "image.effect",
      local: (payload, binary, context) => runLocally("image.effect", payload, binary, context),
    },
  },
});

const primeLabDefinition = defineAtlasApp({
  id: "compute-lab",
  name: "Prime Sprint",
  description: "A deterministic prime-count benchmark for host versus device.",
  tasks: {
    count: {
      action: "compute.primes",
      local: (payload, binary, context) => runLocally("compute.primes", payload, binary, context),
    },
  },
});

const HUB_STORAGE_KEY = "atlas.hub.v1";
const PLACEHOLDER_SOCKET_URL = "ws://127.0.0.1:9/ws";

export interface HubInfo {
  name: string;
  version: string;
  protocol: number;
  room: { name: string; code: string };
  lanUrls: string[];
  serverTime: number;
}

export interface AtlasUiContextValue {
  client: AtlasClient;
  runtime: AtlasRuntime;
  state: AtlasClientState;
  pixelLab: WrappedAtlasApp;
  primeLab: WrappedAtlasApp;
  clientName: string;
  clientKind: ClientKind;
  roomParam?: string;
  inviteUrl: string;
  homeUrl: string;
  agentHubUrl: string;
  /** True for the static GitHub Pages build, which has no hub and runs apps on this device. */
  staticPreview: boolean;
  /** True inside the native app shell, or when the web UI is opened with ?app=1 for development. */
  appMode: boolean;
  /** Saved hub connection in app mode. Null means the pairing screen is shown. */
  hubConfig: HubConfig | null;
  hubUrl: string | null;
  /** Origin of the hub that serves this screen: paired hub, page origin, or empty in static preview. */
  hubBaseUrl: string;
  hubInfo: HubInfo | null;
  /** Check a hub address, validate its room code, save it and connect. */
  pairHub: (input: string, room?: string) => Promise<void>;
  /** Forget the saved hub and return to the pairing screen. */
  clearHub: () => void;
  /** Forget the room code (keep the hub address) and join the hub's home room. */
  reconnectHome: () => void;
  version: string;
}

const AtlasUiContext = createContext<AtlasUiContextValue | null>(null);

interface DetectedDevice {
  kind: ClientKind;
  name: string;
  platform: string;
}

function detectDevice(): DetectedDevice {
  const ua = navigator.userAgent;
  const isIPad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  const isTablet = isIPad || /Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  const isPhone = !isTablet && /iPhone|iPod|Android.*Mobile|Windows Phone|Mobile/i.test(ua);
  const kind: ClientKind = isTablet ? "tablet" : isPhone ? "phone" : "desktop";

  // Electron adds its own token to the user agent. The desktop app uses the
  // same pairing flow as the phone app, but reports itself as a computer app.
  const isElectron = /Electron\//i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isLinux = /Linux/i.test(ua) && !/Android/i.test(ua);

  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";

  let name: string;
  if (kind === "phone") name = /iPhone/i.test(ua) ? "iPhone" : "Android phone";
  else if (kind === "tablet") name = isIPad ? "iPad" : "Tablet";
  else if (isElectron) name = isWindows ? "Windows app" : isLinux ? "Linux app" : "Desktop app";
  else if (/Mac OS X/i.test(ua)) name = "Mac browser";
  else if (isWindows) name = "Windows browser";
  else if (/CrOS/i.test(ua)) name = "Chromebook";
  else if (isLinux) name = "Linux browser";
  else name = "This browser";

  const nativePlatform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : "web";
  const platform =
    nativePlatform === "android"
      ? "Atlas app (Android)"
      : nativePlatform === "ios"
        ? "Atlas app (iOS)"
        : isElectron
          ? isWindows
            ? "Atlas app (Windows)"
            : isLinux
              ? "Atlas app (Linux)"
              : "Atlas app (desktop)"
          : browser;

  return { kind, name, platform };
}

function websocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

function hubInfoFrom(value: unknown): HubInfo | null {
  if (!value || typeof value !== "object") return null;
  const info = value as Record<string, unknown>;
  const room =
    info.room && typeof info.room === "object" ? (info.room as Record<string, unknown>) : null;
  if (
    typeof info.name !== "string" ||
    typeof info.version !== "string" ||
    typeof info.protocol !== "number" ||
    !room ||
    typeof room.name !== "string" ||
    typeof room.code !== "string"
  ) {
    return null;
  }
  return {
    name: info.name,
    version: info.version,
    protocol: info.protocol,
    room: { name: room.name, code: room.code },
    lanUrls: Array.isArray(info.lanUrls)
      ? info.lanUrls.filter((url): url is string => typeof url === "string")
      : [],
    serverTime: typeof info.serverTime === "number" ? info.serverTime : Date.now(),
  };
}

function loadStoredHub(): HubConfig | null {
  try {
    const raw = window.localStorage.getItem(HUB_STORAGE_KEY);
    return raw ? parseHubConfig(JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

function saveStoredHub(config: HubConfig | null): void {
  try {
    if (config) window.localStorage.setItem(HUB_STORAGE_KEY, JSON.stringify(config));
    else window.localStorage.removeItem(HUB_STORAGE_KEY);
  } catch {
    // Some WebViews block storage. Pairing still works for this session.
  }
}

/** A hub passed in the launch URL, for example ?app=1&hub=192.168.1.20:3000&room=AB12CD. */
function readLinkedHub(): HubConfig | null {
  const params = new URLSearchParams(window.location.search);
  const rawHub = params.get("hub");
  if (!rawHub) return null;
  try {
    const url = normalizeHubUrl(rawHub);
    const room = normalizeRoomCode(params.get("room") ?? "");
    return { url, ...(room ? { room } : {}) };
  } catch {
    return null;
  }
}

class HubAnsweredError extends Error {}

async function fetchHubInfo(url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${url}/api/info`, {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new HubAnsweredError(`The hub answered with HTTP ${response.status}.`);
    }
    const raw = await response.text();
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new HubAnsweredError("That address answered, but it is not an Atlas hub.");
    }
  } catch (error) {
    if (error instanceof HubAnsweredError) throw error;
    if (controller.signal.aborted) {
      throw new Error(
        `No answer from ${url}. Check that the hub is running and this device is on the same Wi-Fi.`,
      );
    }
    throw new Error(
      `Could not reach ${url}. Check the address and that this device is on the same Wi-Fi as the hub.`,
    );
  } finally {
    clearTimeout(timer);
  }
}

export function AtlasProvider({ children }: { children: ReactNode }) {
  // The GitHub Pages build has no hub behind it. It shows a local workspace and runs apps on this device.
  const staticPreview = import.meta.env.MODE === "pages";
  const appMode = useMemo(
    () =>
      !staticPreview &&
      (Capacitor.isNativePlatform() ||
        new URLSearchParams(window.location.search).get("app") === "1"),
    [staticPreview],
  );
  const device = useMemo(detectDevice, []);
  const roomParam = useMemo(() => {
    if (appMode) return undefined;
    const raw = new URLSearchParams(window.location.search).get("room");
    const clean = raw?.trim().toUpperCase();
    return clean ? clean.slice(0, 12) : undefined;
  }, [appMode]);

  const [clientGeneration, setClientGeneration] = useState(0);
  const [hubConfig, setHubConfig] = useState<HubConfig | null>(() => {
    if (!appMode) return null;
    const linked = readLinkedHub();
    if (linked) {
      saveStoredHub(linked);
      return linked;
    }
    return loadStoredHub();
  });
  const [hubInfo, setHubInfo] = useState<HubInfo | null>(null);

  // Read-only hub details: hub name, room code and LAN URLs for invite links.
  useEffect(() => {
    if (staticPreview) return;
    if (appMode && !hubConfig) {
      setHubInfo(null);
      return;
    }
    const base = appMode ? hubConfig!.url : window.location.origin;
    let cancelled = false;
    fetch(`${base}/api/info`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((info: unknown) => {
        if (!cancelled) setHubInfo(hubInfoFrom(info));
      })
      .catch(() => {
        // The WebSocket connection state is the source of truth for reachability.
      });
    return () => {
      cancelled = true;
    };
  }, [appMode, hubConfig, staticPreview]);

  // Drop a one-time hub link from the address bar after it has been saved.
  useEffect(() => {
    if (!appMode) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("hub")) return;
    url.searchParams.delete("hub");
    url.searchParams.delete("room");
    const search = url.searchParams.toString();
    window.history.replaceState(null, "", `${url.pathname}${search ? `?${search}` : ""}${url.hash}`);
  }, [appMode]);

  const clientUrl = staticPreview
    ? null
    : appMode
      ? hubConfig
        ? hubSocketUrl(hubConfig.url)
        : null
      : websocketUrl();
  const clientRoom = appMode ? hubConfig?.room : roomParam;

  const client = useMemo(
    () =>
      new AtlasClient({
        url: clientUrl ?? PLACEHOLDER_SOCKET_URL,
        ...(clientRoom ? { room: clientRoom } : {}),
        client: { name: device.name, kind: device.kind, platform: device.platform },
        autoReconnect: true,
      }),
    // clientGeneration lets a repeated Connect or Change hub create a fresh connection.
    [clientUrl, clientRoom, device, clientGeneration],
  );
  const runtime = useMemo(() => new AtlasRuntime(client), [client]);
  const pixelLab = useMemo(() => runtime.wrap(pixelLabDefinition), [runtime]);
  const primeLab = useMemo(() => runtime.wrap(primeLabDefinition), [runtime]);
  const clientState = useSyncExternalStore(client.subscribe, client.getState, client.getState);
  const [previewSince] = useState(() => Date.now());
  const state = useMemo<AtlasClientState>(() => {
    if (!staticPreview || clientState.snapshot) return clientState;
    const snapshot: RoomSnapshot = {
      room: { name: "Static preview", code: "LOCAL", createdAt: previewSince },
      hosts: [],
      clients: [
        {
          id: "local-preview",
          name: device.name,
          kind: device.kind,
          ...(device.platform ? { platform: device.platform } : {}),
          joinedAt: previewSince,
        },
      ],
      jobs: [],
      events: [],
      serverTime: previewSince,
    };
    return { ...clientState, snapshot, clientId: "local-preview" };
  }, [staticPreview, clientState, device, previewSince]);

  useEffect(() => {
    if (staticPreview || !clientUrl) return;
    client.connect();
    return () => client.disconnect();
  }, [client, clientUrl, staticPreview]);

  const pairHub = useCallback(async (input: string, roomInput?: string) => {
    const url = normalizeHubUrl(input);
    const room = normalizeRoomCode(roomInput ?? "");
    const info = hubInfoFrom(await fetchHubInfo(url, 6000));
    if (!info) throw new Error("That address answered, but it is not an Atlas hub.");
    if (info.protocol !== PROTOCOL_VERSION) {
      throw new Error(
        `This hub uses protocol ${info.protocol}. This app uses protocol ${PROTOCOL_VERSION}. Update both, then try again.`,
      );
    }
    if (room && info.room.code.toUpperCase() !== room) {
      throw new Error(
        `Room ${room} does not match this hub. Leave the room code empty to join "${info.room.name}", or check the code on the hub screen.`,
      );
    }
    const config: HubConfig = { url, ...(room ? { room } : {}) };
    saveStoredHub(config);
    setHubInfo(info);
    setHubConfig(config);
    setClientGeneration((value) => value + 1);
  }, []);

  const clearHub = useCallback(() => {
    saveStoredHub(null);
    setHubInfo(null);
    setHubConfig(null);
    setClientGeneration((value) => value + 1);
  }, []);

  const reconnectHome = useCallback(() => {
    setHubConfig((previous) => {
      if (!previous) return previous;
      const next: HubConfig = { url: previous.url };
      saveStoredHub(next);
      return next;
    });
    setClientGeneration((value) => value + 1);
  }, []);

  const hubBaseUrl = staticPreview
    ? ""
    : appMode
      ? (hubConfig?.url ?? "")
      : window.location.origin;
  const lanUrls = hubInfo?.lanUrls ?? [];

  // Links shared from a hub open on localhost must point at the LAN address a phone can reach.
  // In the app, the paired hub address is already the LAN address.
  const shareBase = useMemo(() => {
    const baseHref = appMode ? (hubConfig?.url ?? window.location.origin) : window.location.href;
    const url = new URL(baseHref);
    if (!appMode && isLoopbackHost(url.hostname) && lanUrls[0]) {
      try {
        const lan = new URL(lanUrls[0]);
        url.protocol = lan.protocol;
        url.host = lan.host;
      } catch {
        // Keep the page origin if the hub reported an invalid URL.
      }
    }
    return url;
  }, [appMode, hubConfig, lanUrls]);

  const agentHubUrl = `${shareBase.protocol}//${shareBase.host}`;
  const roomCode = staticPreview ? undefined : state.snapshot?.room.code;
  const inviteUrl = useMemo(() => {
    if (!roomCode) return "";
    const url = new URL(shareBase.toString());
    url.hash = "";
    url.search = "";
    url.searchParams.set("room", roomCode);
    return url.toString();
  }, [roomCode, shareBase]);

  const homeUrl = useMemo(() => {
    const url = new URL(shareBase.toString());
    url.hash = "";
    url.search = "";
    return url.toString();
  }, [shareBase]);

  const value = useMemo<AtlasUiContextValue>(
    () => ({
      client,
      runtime,
      state,
      pixelLab,
      primeLab,
      clientName: device.name,
      clientKind: device.kind,
      ...(roomParam ? { roomParam } : {}),
      inviteUrl,
      homeUrl,
      agentHubUrl,
      staticPreview,
      appMode,
      hubConfig,
      hubUrl: appMode ? (hubConfig?.url ?? null) : null,
      hubBaseUrl,
      hubInfo,
      pairHub,
      clearHub,
      reconnectHome,
      version: "0.1.0",
    }),
    [
      client,
      runtime,
      state,
      pixelLab,
      primeLab,
      device,
      roomParam,
      inviteUrl,
      homeUrl,
      agentHubUrl,
      staticPreview,
      appMode,
      hubConfig,
      hubBaseUrl,
      hubInfo,
      pairHub,
      clearHub,
      reconnectHome,
    ],
  );

  return <AtlasUiContext.Provider value={value}>{children}</AtlasUiContext.Provider>;
}

export function useAtlas(): AtlasUiContextValue {
  const value = useContext(AtlasUiContext);
  if (!value) throw new Error("useAtlas must be used inside AtlasProvider.");
  return value;
}
