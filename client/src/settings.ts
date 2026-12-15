import { api } from "./api";

export type ControlId =
  | "ls" | "rs" | "dpad" | "a" | "b" | "x" | "y" | "l1" | "l2" | "r1" | "r2"
  | "start" | "select" | "touchpad" | "keyboard" | "mouse";

export interface ControlPos { x: number; y: number; size: number; hidden?: boolean } // x/y in % of screen, size in px at scale 1
export type Layout = Record<ControlId, ControlPos>;

export interface Settings {
  stream: {
    resolution: "720p" | "1080p" | "1440p" | "4k";
    fps: 30 | 60 | 120;
    bitrateKbps: number; // 0 = automatic for the resolution
    adaptive: boolean;
    batterySaver: boolean;
    showStats: boolean;
  };
  controller: { deadzone: number; vibration: boolean; swapAB: boolean };
  touch: { mode: "auto" | "always" | "never"; opacity: number; scale: number; haptics: boolean; layouts: Record<string, Partial<Layout>> };
}

export const DEFAULT_LAYOUT: Layout = {
  ls: { x: 14, y: 68, size: 130 },
  rs: { x: 72, y: 80, size: 110 },
  dpad: { x: 28, y: 84, size: 120 },
  a: { x: 88, y: 66, size: 62 },
  b: { x: 94, y: 52, size: 62 },
  x: { x: 82, y: 52, size: 62 },
  y: { x: 88, y: 38, size: 62 },
  l1: { x: 10, y: 30, size: 64 },
  l2: { x: 10, y: 16, size: 64 },
  r1: { x: 90, y: 22, size: 64 },
  r2: { x: 78, y: 16, size: 64 },
  select: { x: 42, y: 10, size: 50 },
  start: { x: 58, y: 10, size: 50 },
  touchpad: { x: 50, y: 50, size: 150, hidden: true },
  keyboard: { x: 34, y: 10, size: 44 },
  mouse: { x: 66, y: 10, size: 44 },
};

export const DEFAULTS: Settings = {
  stream: { resolution: "1080p", fps: 60, bitrateKbps: 0, adaptive: true, batterySaver: false, showStats: false },
  controller: { deadzone: 0.12, vibration: true, swapAB: false },
  touch: { mode: "auto", opacity: 0.75, scale: 1, haptics: true, layouts: {} },
};

const LOCAL = "gamebridge.settings";

function merge<T>(base: T, over: any): T {
  if (!over || typeof over !== "object") return structuredClone(base);
  const out: any = Array.isArray(base) ? [] : {};
  for (const k of Object.keys(base as any)) {
    const b = (base as any)[k];
    out[k] = b && typeof b === "object" && !Array.isArray(b) && k !== "layouts" ? merge(b, over[k]) : over[k] ?? structuredClone(b);
  }
  return out;
}

let current: Settings = merge(DEFAULTS, (() => { try { return JSON.parse(localStorage.getItem(LOCAL) ?? "null"); } catch { return null; } })());
let syncTimer: number | undefined;

export const settings = (): Settings => current;

/** Replace settings from the server (cloud sync). */
export function loadRemote(remote: any): void {
  if (remote && Object.keys(remote).length) {
    current = merge(DEFAULTS, remote);
    try { localStorage.setItem(LOCAL, JSON.stringify(current)); } catch { /* ignore */ }
  }
}

export function update(fn: (s: Settings) => void): void {
  fn(current);
  try { localStorage.setItem(LOCAL, JSON.stringify(current)); } catch { /* ignore */ }
  clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => api("PUT", "/api/me/settings", current).catch(() => {}), 800);
}

export function layoutFor(gameKey?: string): Layout {
  const s = current.touch.layouts;
  const base = { ...DEFAULT_LAYOUT, ...(s.default ?? {}) } as Layout;
  return gameKey && s[gameKey] ? ({ ...base, ...s[gameKey] } as Layout) : base;
}

export const RESOLUTIONS = { "720p": [1280, 720], "1080p": [1920, 1080], "1440p": [2560, 1440], "4k": [3840, 2160] } as const;

export function autoBitrate(res: keyof typeof RESOLUTIONS, fps: number): number {
  const base = { "720p": 8000, "1080p": 20000, "1440p": 35000, "4k": 60000 }[res];
  return Math.round(base * (fps >= 120 ? 1.6 : fps <= 30 ? 0.6 : 1));
}

export interface Quality { width: number; height: number; fps: number; bitrateKbps: number }

export function targetQuality(s: Settings = current): Quality {
  let res = s.stream.resolution;
  let fps: number = s.stream.fps;
  if (s.stream.batterySaver) {
    res = "720p";
    fps = Math.min(fps, 30);
  }
  const [width, height] = RESOLUTIONS[res];
  let bitrateKbps = s.stream.bitrateKbps || autoBitrate(res, fps);
  if (s.stream.batterySaver) bitrateKbps = Math.min(bitrateKbps, 6000);
  return { width, height, fps, bitrateKbps };
}
