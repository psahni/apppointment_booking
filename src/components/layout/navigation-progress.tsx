"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const NAV_START_EVENT = "nuvortiq:navigation-start";
const SAFETY_TIMEOUT_MS = 12_000;
const COMPLETE_HIDE_MS = 220;

export function startNavigationProgress() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NAV_START_EVENT));
  }
}

export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const routeKey = `${pathname}?${searchParams.toString()}`;
  const [state, setState] = useState<"idle" | "loading" | "completing">("idle");
  const lastRoute = useRef(routeKey);
  const safetyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearTimers() {
    if (safetyTimer.current) { clearTimeout(safetyTimer.current); safetyTimer.current = null; }
    if (hideTimer.current) { clearTimeout(hideTimer.current); hideTimer.current = null; }
  }

  useEffect(() => {
    function begin() {
      clearTimers();
      setState("loading");
      safetyTimer.current = setTimeout(() => setState("idle"), SAFETY_TIMEOUT_MS);
    }

    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as HTMLElement | null)?.closest("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      let target: URL;
      try { target = new URL(anchor.href, window.location.href); } catch { return; }
      if (target.origin !== window.location.origin) return;
      if (target.pathname === window.location.pathname && target.search === window.location.search) return;
      begin();
    }

    window.addEventListener(NAV_START_EVENT, begin);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener(NAV_START_EVENT, begin);
      document.removeEventListener("click", onClick, true);
      clearTimers();
    };
  }, []);

  useEffect(() => {
    if (lastRoute.current === routeKey) return;
    lastRoute.current = routeKey;
    clearTimers();
    setState((current) => {
      if (current === "idle") return "idle";
      hideTimer.current = setTimeout(() => setState("idle"), COMPLETE_HIDE_MS);
      return "completing";
    });
  }, [routeKey]);

  if (state === "idle") return null;

  return (
    <div
      role="progressbar"
      aria-label="Loading page"
      aria-busy="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-[3px] overflow-hidden bg-primary/15"
    >
      <div
        className={`h-full bg-primary transition-opacity duration-200 ${
          state === "completing" ? "w-full opacity-0" : "ui-progress-bar opacity-100"
        }`}
      />
    </div>
  );
}
