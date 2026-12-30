import { useEffect, useState } from "react";
import { getCurrentZoom } from "../zoom";

export const DEFAULT_SIDEBAR_W = 230;
export const MIN_SIDEBAR_W = 190;
export const MAX_SIDEBAR_W = 340;

export const DEFAULT_INSPECTOR_W = 250;
export const MIN_INSPECTOR_W = 200;
export const MAX_INSPECTOR_W = 520;

export const DEFAULT_TERMINAL_H = 240;
export const MIN_TERMINAL_H = 120;
export const MAX_TERMINAL_H = 520;

export const MIN_CENTER_W = 440;
export const MIN_MAIN_H = 240;
export const CHROME_VERTICAL_H = 78; // 38px topbar + 40px chat header

export interface EffectiveViewport {
  vw: number;
  vh: number;
  zoom: number;
}

export function getEffectiveViewport(): EffectiveViewport {
  const z = getCurrentZoom() || 1;
  return {
    vw: Math.max(320, window.innerWidth / z),
    vh: Math.max(240, window.innerHeight / z),
    zoom: z,
  };
}

export function useEffectiveViewport(): EffectiveViewport {
  const [vp, setVp] = useState<EffectiveViewport>(() => getEffectiveViewport());

  useEffect(() => {
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        setVp(getEffectiveViewport());
      });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("handoff-zoom-change", schedule);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("handoff-zoom-change", schedule);
    };
  }, []);

  return vp;
}

export interface LayoutBudget {
  vw: number;
  vh: number;
  zoom: number;
  /** True when Sidebar should float as a slide-over drawer instead of docking */
  sidebarOverlay: boolean;
  /** True when Inspector should float as a slide-over drawer instead of docking */
  inspectorOverlay: boolean;
  /** Max allowed docked width for Sidebar right now */
  maxSidebarW: number;
  /** Max allowed docked width for Inspector right now */
  maxInspectorW: number;
  /** Max allowed height for Terminal right now */
  maxTerminalH: number;
  /** Clamp a desired Sidebar width to the current budget */
  clampSidebarW: (desired: number) => number;
  /** Clamp a desired Inspector width to the current budget */
  clampInspectorW: (desired: number) => number;
  /** Clamp a desired Terminal height to the current budget */
  clampTerminalH: (desired: number) => number;
}

export function useLayoutBudget(
  sidebarOpen: boolean,
  inspectorOpen: boolean,
  sidebarPrefW: number,
  inspectorPrefW: number
): LayoutBudget {
  const { vw, vh, zoom } = useEffectiveViewport();

  const sidebarOverlay = vw < 780;
  const inspectorOverlay =
    vw < 1040 && sidebarOpen && inspectorOpen
      ? true
      : vw < 760 && inspectorOpen;

  const dockedSidebarReserve =
    sidebarOpen && !sidebarOverlay
      ? Math.min(Math.max(sidebarPrefW, MIN_SIDEBAR_W), MAX_SIDEBAR_W)
      : 0;

  const dockedInspectorReserve =
    inspectorOpen && !inspectorOverlay
      ? Math.min(Math.max(inspectorPrefW, MIN_INSPECTOR_W), MAX_INSPECTOR_W)
      : 0;

  const maxSidebarW = sidebarOverlay
    ? Math.max(MIN_SIDEBAR_W, Math.min(MAX_SIDEBAR_W, Math.floor(vw - 48)))
    : Math.max(
        MIN_SIDEBAR_W,
        Math.min(MAX_SIDEBAR_W, Math.floor(vw - MIN_CENTER_W - dockedInspectorReserve))
      );

  const maxInspectorW = inspectorOverlay
    ? Math.max(MIN_INSPECTOR_W, Math.min(MAX_INSPECTOR_W, Math.floor(vw - 32)))
    : Math.max(
        MIN_INSPECTOR_W,
        Math.min(MAX_INSPECTOR_W, Math.floor(vw - MIN_CENTER_W - dockedSidebarReserve))
      );

  const maxTerminalH = Math.max(
    MIN_TERMINAL_H,
    Math.min(MAX_TERMINAL_H, Math.floor(vh - CHROME_VERTICAL_H - MIN_MAIN_H))
  );

  return {
    vw,
    vh,
    zoom,
    sidebarOverlay,
    inspectorOverlay,
    maxSidebarW,
    maxInspectorW,
    maxTerminalH,
    clampSidebarW: (d: number) => Math.max(MIN_SIDEBAR_W, Math.min(maxSidebarW, Math.round(d))),
    clampInspectorW: (d: number) => Math.max(MIN_INSPECTOR_W, Math.min(maxInspectorW, Math.round(d))),
    clampTerminalH: (d: number) => Math.max(MIN_TERMINAL_H, Math.min(maxTerminalH, Math.round(d))),
  };
}
