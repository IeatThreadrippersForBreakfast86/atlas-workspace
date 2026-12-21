import { useCallback, useEffect, useState } from "react";
import type { AppId } from "../../src/protocol";

export type Route =
  | { name: "overview" }
  | { name: "apps" }
  | { name: "network" }
  | { name: "activity" }
  | { name: "app"; appId: AppId };

export function parseRoute(hash: string): Route {
  const path = hash.replace(/^#\/?/, "").split("?")[0].replace(/\/+$/, "");
  if (path === "apps") return { name: "apps" };
  if (path === "network") return { name: "network" };
  if (path === "activity") return { name: "activity" };
  if (path === "app/pixel-lab") return { name: "app", appId: "pixel-lab" };
  if (path === "app/compute-lab") return { name: "app", appId: "compute-lab" };
  return { name: "overview" };
}

export function routePath(route: Route): string {
  switch (route.name) {
    case "overview":
      return "#/overview";
    case "apps":
      return "#/apps";
    case "network":
      return "#/network";
    case "activity":
      return "#/activity";
    case "app":
      return `#/app/${route.appId}`;
  }
}

export function routeKey(route: Route): string {
  return route.name === "app" ? `app:${route.appId}` : route.name;
}

export function useRoute(): [Route, (route: Route) => void] {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));

  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  const navigate = useCallback((next: Route) => {
    const target = routePath(next);
    if (window.location.hash === target) {
      setRoute(next);
    } else {
      window.location.hash = target;
    }
  }, []);

  return [route, navigate];
}
