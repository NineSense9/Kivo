import { useCallback, useEffect, useState } from "react";

export function parseHash(): string[] {
  const raw = window.location.hash.replace(/^#\/?/, "");
  return raw.split("?")[0].split("/").filter(Boolean).map(decodeURIComponent);
}

export function useHashRoute(): [string[], (path: string) => void] {
  const [route, setRoute] = useState<string[]>(parseHash);
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const navigate = useCallback((path: string) => {
    window.location.hash = path.startsWith("/") ? path : `/${path}`;
  }, []);
  return [route, navigate];
}

export function hashQuery(): URLSearchParams {
  const q = window.location.hash.split("?")[1] ?? "";
  return new URLSearchParams(q);
}
