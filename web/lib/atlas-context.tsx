import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ClientKind, RoomSnapshot } from "../../src/protocol";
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
  agentHubUrl: string;
  /** True for the static GitHub Pages build, which has no hub and runs apps on this device. */
  staticPreview: boolean;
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

  return { kind, name, platform: browser };
}

function websocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/ws`;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

export function AtlasProvider({ children }: { children: ReactNode }) {
  // The GitHub Pages build has no hub behind it. It shows a local workspace and runs apps on this device.
  const staticPreview = import.meta.env.MODE === "pages";
  const device = useMemo(detectDevice, []);
  const roomParam = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get("room");
    const clean = raw?.trim().toUpperCase();
    return clean ? clean.slice(0, 12) : undefined;
  }, []);
  const [lanUrls, setLanUrls] = useState<string[]>([]);

  useEffect(() => {
    if (staticPreview) return;
    let cancelled = false;
    fetch("/api/info")
      .then((response) => (response.ok ? response.json() : null))
      .then((info: unknown) => {
        if (cancelled || !info || typeof info !== "object") return;
        const urls = (info as { lanUrls?: unknown }).lanUrls;
        if (Array.isArray(urls)) {
          setLanUrls(urls.filter((url): url is string => typeof url === "string"));
        }
      })
      .catch(() => {
        // Keep the page origin when the info endpoint is not reachable.
      });
    return () => {
      cancelled = true;
    };
  }, [staticPreview]);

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
    if (staticPreview) return;
    client.connect();
    return () => client.disconnect();
  }, [client, staticPreview]);

  // Links shared from a hub open on localhost must point at the LAN address a phone can reach.
  const shareBase = useMemo(() => {
    const url = new URL(window.location.href);
    if (isLoopbackHost(url.hostname) && lanUrls[0]) {
      try {
        const lan = new URL(lanUrls[0]);
        url.protocol = lan.protocol;
        url.host = lan.host;
      } catch {
        // Keep the page origin if the hub reported an invalid URL.
      }
    }
    return url;
  }, [lanUrls]);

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
    ],
  );

  return <AtlasUiContext.Provider value={value}>{children}</AtlasUiContext.Provider>;
}

export function useAtlas(): AtlasUiContextValue {
  const value = useContext(AtlasUiContext);
  if (!value) throw new Error("useAtlas must be used inside AtlasProvider.");
  return value;
}
