import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ClientKind } from "../../src/protocol";
import {
  AtlasClient,
  AtlasRuntime,
  defineAtlasApp,
  type AtlasClientState,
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
  else if (/Mac OS X/i.test(ua)) name = "Mac browser";
  else if (/Windows/i.test(ua)) name = "Windows browser";
  else if (/CrOS/i.test(ua)) name = "Chromebook";
  else if (/Linux/i.test(ua)) name = "Linux browser";
  else name = "This browser";

  try {
    const saved = window.localStorage.getItem("atlas.deviceName");
    if (saved && saved.trim()) name = saved.trim().slice(0, 48);
  } catch {
    // Private mode can block localStorage. The detected name still works.
  }
  return { kind, name, platform: browser };
}

function websocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

export function AtlasProvider({ children }: { children: ReactNode }) {
  const device = useMemo(detectDevice, []);
  const roomParam = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get("room");
    const clean = raw?.trim().toUpperCase();
    return clean ? clean.slice(0, 12) : undefined;
  }, []);

  const client = useMemo(
    () =>
      new AtlasClient({
        url: websocketUrl(),
        ...(roomParam ? { room: roomParam } : {}),
        client: { name: device.name, kind: device.kind, platform: device.platform },
        autoReconnect: true,
      }),
    [device, roomParam],
  );
  const runtime = useMemo(() => new AtlasRuntime(client), [client]);
  const pixelLab = useMemo(() => runtime.wrap(pixelLabDefinition), [runtime]);
  const primeLab = useMemo(() => runtime.wrap(primeLabDefinition), [runtime]);
  const state = useSyncExternalStore(client.subscribe, client.getState, client.getState);

  useEffect(() => {
    client.connect();
    return () => client.disconnect();
  }, [client]);

  const roomCode = state.snapshot?.room.code;
  const inviteUrl = useMemo(() => {
    if (!roomCode) return "";
    const url = new URL(window.location.href);
    url.hash = "";
    url.search = "";
    url.searchParams.set("room", roomCode);
    return url.toString();
  }, [roomCode]);

  const homeUrl = useMemo(() => {
    const url = new URL(window.location.href);
    url.hash = "";
    url.search = "";
    return url.toString();
  }, []);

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
      version: "0.1.0",
    }),
    [client, runtime, state, pixelLab, primeLab, device, roomParam, inviteUrl, homeUrl],
  );

  return <AtlasUiContext.Provider value={value}>{children}</AtlasUiContext.Provider>;
}

export function useAtlas(): AtlasUiContextValue {
  const value = useContext(AtlasUiContext);
  if (!value) throw new Error("useAtlas must be used inside AtlasProvider.");
  return value;
}
