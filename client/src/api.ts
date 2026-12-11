// REST + WebSocket access to the GameBridge server, with token refresh.

export interface Game {
  hostId: string;
  hostName: string;
  hostOnline: boolean;
  id: string;
  title: string;
  platform: string;
  kind: "pc" | "retro";
  system: string | null;
  installed: boolean;
  artwork: string | null;
  playtimeMinutes: number;
  lastPlayed: string | null;
  favorite: boolean;
}

export interface Host {
  id: string;
  name: string;
  os: string;
  online: boolean;
  games: number;
  lastSeenAt: string | null;
  status: { encoder?: string; encoders?: string[]; otherCodecs?: string[]; hardwareEncoding?: boolean; currentGame?: string; streaming?: boolean };
}

export interface Me {
  id: string;
  email: string;
  displayName: string;
  settings: any;
  hasPassword: boolean;
  providers: string[];
  deviceId: string;
}

const KEY = "gamebridge.auth";
interface Tokens { accessToken: string; refreshToken: string; deviceId: string; expiresAt: number }

let tokens: Tokens | null = load();
function load(): Tokens | null {
  try { return JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { return null; }
}
function save(t: Tokens | null): void {
  tokens = t;
  try { t ? localStorage.setItem(KEY, JSON.stringify(t)) : localStorage.removeItem(KEY); } catch { /* private mode */ }
}

export const isSignedIn = () => tokens !== null;
export const onSignedOut = new Set<() => void>();

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function deviceInfo(): { deviceName: string; platform: string } {
  const ua = navigator.userAgent;
  const platform = /Android TV|AFT|BRAVIA|SmartTV/i.test(ua) ? "androidtv" : /Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) ? "ios"
    : /Windows/i.test(ua) ? "windows" : /Mac/i.test(ua) ? "macos" : /Linux/i.test(ua) ? "linux" : "web";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const names: Record<string, string> = { android: "Android", androidtv: "Android TV", ios: "iPhone/iPad", windows: "Windows", macos: "Mac", linux: "Linux", web: "Web" };
  return { deviceName: `${browser} on ${names[platform]}`, platform };
}

function accept(r: { accessToken: string; refreshToken: string; deviceId: string; expiresIn: number }): void {
  save({ accessToken: r.accessToken, refreshToken: r.refreshToken, deviceId: r.deviceId, expiresAt: Date.now() + r.expiresIn * 1000 });
}

// Inside the Android app (a WebView showing this UI from the PC) the shell
// exposes window.GBAndroid; it remembers which PC we're connected to.
const shell = (globalThis as any).GBAndroid as { server(): string; choose(): void } | undefined;
export const inAndroidApp = !!shell;
export const shellServer: string = shell?.server?.() ?? "";
/** Base URL for API calls; empty means same origin (the normal case). */
export const API_BASE: string = shellServer && (() => { try { return new URL(shellServer).origin !== location.origin; } catch { return false; } })() ? shellServer.replace(/\/$/, "") : "";
export function chooseComputer(): void { shell?.choose(); }

let refreshing: Promise<void> | null = null;
async function refresh(): Promise<void> {
  if (!tokens) throw new ApiError(401, "Not signed in");
  refreshing ??= (async () => {
    try {
      const res = await fetch(API_BASE + "/api/auth/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ refreshToken: tokens!.refreshToken }) });
      if (res.status === 401) {
        save(null);
        onSignedOut.forEach((f) => f());
        throw new ApiError(401, "Session expired, please sign in again");
      }
      if (!res.ok) throw new ApiError(res.status, "Could not refresh session");
      accept(await res.json());
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function accessToken(): Promise<string> {
  if (!tokens) throw new ApiError(401, "Not signed in");
  if (Date.now() > tokens.expiresAt - 60_000) await refresh();
  return tokens!.accessToken;
}

export async function api<T = any>(method: string, path: string, body?: unknown, retry = true): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (tokens) headers.authorization = `Bearer ${await accessToken()}`;
  const res = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (res.status === 401 && tokens && retry && !path.startsWith("/api/auth/")) {
    await refresh();
    return api(method, path, body, false);
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, data?.error ?? res.statusText);
  return data as T;
}

export async function signIn(kind: "login" | "register", email: string, password: string, displayName?: string): Promise<void> {
  accept(await api("POST", `/api/auth/${kind}`, { email, password, displayName, ...deviceInfo() }));
}

export async function signInWithProvider(provider: "google" | "apple", idToken: string): Promise<void> {
  accept(await api("POST", "/api/auth/oidc", { provider, idToken, ...deviceInfo() }));
}

export async function signOut(): Promise<void> {
  try { await api("POST", "/api/auth/logout"); } catch { /* already gone */ }
  save(null);
  onSignedOut.forEach((f) => f());
}

export function forgetLocalSession(): void {
  save(null);
}

// ---------------------------------------------------------------------------
// Signaling WebSocket shared by the whole app (host status + stream sessions).

type Handler = (m: any) => void;

export class Signaling {
  private ws: WebSocket | null = null;
  private handlers = new Set<Handler>();
  private queue: string[] = [];
  private backoff = 1000;
  private ping?: number;
  private stopped = false;
  ready = false;
  onStateChange?: (connected: boolean) => void;

  start(): void {
    this.stopped = false;
    this.connect();
  }

  private async connect(): Promise<void> {
    if (this.stopped || !isSignedIn()) return;
    let token: string;
    try { token = await accessToken(); } catch { return; }
    const ws = new WebSocket(API_BASE ? API_BASE.replace(/^http/, "ws") + "/ws" : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "auth.ok") {
        this.ready = true;
        this.backoff = 1000;
        this.onStateChange?.(true);
        for (const q of this.queue.splice(0)) ws.send(q);
        this.ping = window.setInterval(() => this.send({ type: "ping" }), 20_000);
      }
      this.handlers.forEach((h) => h(m));
    };
    ws.onclose = () => {
      this.ready = false;
      clearInterval(this.ping);
      this.onStateChange?.(false);
      this.handlers.forEach((h) => h({ type: "ws.closed" }));
      if (this.stopped) return;
      setTimeout(() => this.connect(), this.backoff + Math.random() * 500);
      this.backoff = Math.min(this.backoff * 2, 15_000);
    };
  }

  send(m: unknown): void {
    const s = JSON.stringify(m);
    if (this.ready && this.ws?.readyState === WebSocket.OPEN) this.ws.send(s);
    else this.queue.push(s);
  }

  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => this.handlers.delete(h);
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }
}
