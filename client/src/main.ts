import { isSignedIn, onSignedOut } from "./api";
import { installNativePads } from "./nativepad";
import type { Page } from "./components";
import { computersPage, profilePage, settingsPage } from "./pages/account";
import { authPage } from "./pages/auth";
import { gamePage, gamesPage, homePage, retroPage } from "./pages/library";
import { store } from "./store";
import { openStream } from "./stream/view";

installNativePads();
import { h, icon, toast } from "./ui";

const app = document.getElementById("app")!;
let current: Page | null = null;
let streaming: (() => void) | null = null;

const NAV = [
  { path: "home", label: "Home", icon: "home" },
  { path: "games", label: "My Games", icon: "games" },
  { path: "computers", label: "Computers", icon: "pc" },
  { path: "retro", label: "Retro", icon: "retro" },
  { path: "settings", label: "Settings", icon: "settings" },
  { path: "profile", label: "Profile", icon: "user" },
] as const;

function parseHash(): { parts: string[]; query: URLSearchParams } {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, qs] = raw.split("?");
  return { parts: path.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(qs ?? "") };
}

function shell(page: Page, active: string): HTMLElement {
  const nav = h("nav", { class: "nav", "aria-label": "Main" },
    h("img", { class: "brand", src: "/icon.svg", alt: "GameBridge" }),
    NAV.map((n) => h("a", { href: `#/${n.path}`, class: n.path === active ? "active" : "", "aria-current": n.path === active ? "page" : undefined, "data-key": `nav:${n.path}` },
      icon(n.icon as any), n.label)));
  return h("div", { class: "shell" }, nav, h("main", { id: "main" }, page.el));
}

function startStream(hostId: string, gameId?: string): void {
  const host = store.hosts.find((x) => x.id === hostId);
  if (!host) { toast("Computer not found"); location.hash = "#/computers"; return; }
  if (!host.online) { toast(`${host.name} is offline`); return; }
  const game = gameId ? store.find(hostId, gameId) : undefined;
  const back = location.hash.startsWith("#/stream") ? (game ? `#/game/${hostId}/${encodeURIComponent(game.id)}` : "#/home") : location.hash;
  streaming?.();
  streaming = openStream(store.sig, {
    hostId, hostName: host.name, gameId, gameTitle: game?.title,
    onExit: () => { streaming = null; if (location.hash.startsWith("#/stream")) location.hash = back; store.refresh().catch(() => {}); },
  });
}

async function route(): Promise<void> {
  const { parts, query } = parseHash();
  const [section = "home", a, b] = parts;

  if (!isSignedIn()) {
    current?.destroy?.();
    const pendingPair = section === "pair" ? query.get("code") : null;
    if (pendingPair) sessionStorage.setItem("gamebridge.pair", pendingPair);
    current = authPage(() => boot());
    app.replaceChildren(current.el);
    return;
  }
  if (!store.loaded) return;

  if (section === "stream" && a) {
    if (!streaming) startStream(a, b);
    return;
  }
  if (streaming && section !== "stream") { streaming(); streaming = null; }

  current?.destroy?.();
  let active = section;
  switch (section) {
    case "games": current = gamesPage(); break;
    case "game": current = gamePage(a, b, (g) => { location.hash = `#/stream/${g.hostId}/${encodeURIComponent(g.id)}`; }); active = "games"; break;
    case "computers": current = computersPage(); break;
    case "pair": current = computersPage(query.get("code") ?? undefined); active = "computers"; break;
    case "retro": current = retroPage(); break;
    case "settings": current = settingsPage(); break;
    case "profile": current = profilePage(); break;
    default: current = homePage(); active = "home";
  }
  app.replaceChildren(shell(current, active));
  window.scrollTo(0, 0);
}

async function boot(): Promise<void> {
  if (!isSignedIn()) return route();
  app.replaceChildren(h("div", { class: "status-msg", style: { position: "fixed", inset: "0", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "12px" } }, h("div", { class: "spinner" }), "Loading…"));
  try {
    await store.init();
  } catch (e: any) {
    if (!isSignedIn()) return route();
    app.replaceChildren(h("div", { class: "empty" }, h("p", null, `Could not reach the GameBridge server: ${e.message}`), h("button", { class: "btn", onclick: () => boot() }, "Retry")));
    return;
  }
  const pending = sessionStorage.getItem("gamebridge.pair");
  if (pending) {
    sessionStorage.removeItem("gamebridge.pair");
    location.hash = `#/pair?code=${pending}`;
  }
  route();
}

onSignedOut.add(() => {
  streaming?.();
  streaming = null;
  store.reset();
  location.hash = "#/home";
  route();
});
window.addEventListener("hashchange", route);

// ---------------------------------------------------------------------------
// Controller / TV-remote navigation: arrow keys or D-pad move focus spatially,
// A/Enter activates, B/Backspace goes back. Disabled while streaming.

function focusables(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input, select, [tabindex='0']")]
    .filter((el) => el.offsetParent !== null && !el.closest(".stream"));
}

function moveFocus(dir: "up" | "down" | "left" | "right"): void {
  const els = focusables();
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !els.includes(cur)) { (document.querySelector<HTMLElement>("main a.game, main .btn") ?? els[0])?.focus(); return; }
  const r = cur.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let best: HTMLElement | null = null, bestScore = Infinity;
  for (const el of els) {
    if (el === cur) continue;
    const o = el.getBoundingClientRect();
    const ox = o.left + o.width / 2, oy = o.top + o.height / 2;
    const dx = ox - cx, dy = oy - cy;
    const ok = dir === "up" ? dy < -4 : dir === "down" ? dy > 4 : dir === "left" ? dx < -4 : dx > 4;
    if (!ok) continue;
    const main = dir === "up" || dir === "down" ? Math.abs(dy) : Math.abs(dx);
    const cross = dir === "up" || dir === "down" ? Math.abs(dx) : Math.abs(dy);
    const score = main + cross * 2.5;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (best) { best.focus(); best.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); }
}

window.addEventListener("keydown", (e) => {
  if (streaming) return;
  const t = e.target as HTMLElement;
  const typing = t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA";
  const dirs: Record<string, "up" | "down" | "left" | "right"> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
  if (dirs[e.key] && !(typing && (e.key === "ArrowLeft" || e.key === "ArrowRight"))) { e.preventDefault(); moveFocus(dirs[e.key]); }
  else if ((e.key === "Backspace" || e.key === "GoBack" || e.key === "BrowserBack") && !typing && location.hash !== "#/home") { e.preventDefault(); history.back(); }
});

let padPrev = 0, padRepeat = 0;
function pollNavPad(): void {
  requestAnimationFrame(pollNavPad);
  if (streaming) return;
  const g = (navigator.getGamepads?.() ?? []).find((p) => p?.connected);
  if (!g) return;
  let bits = 0;
  [0, 1, 12, 13, 14, 15].forEach((i, k) => { if (g.buttons[i]?.pressed) bits |= 1 << k; });
  const ax = g.axes[0] ?? 0, ay = g.axes[1] ?? 0;
  if (ay < -0.6) bits |= 1 << 2; if (ay > 0.6) bits |= 1 << 3; if (ax < -0.6) bits |= 1 << 4; if (ax > 0.6) bits |= 1 << 5;
  const now = performance.now();
  const pressed = bits & ~padPrev;
  const held = bits & 0b111100;
  const fire = (k: number) => {
    if (k === 0) (document.activeElement as HTMLElement | null)?.click();
    else if (k === 1) history.back();
    else moveFocus((["up", "down", "left", "right"] as const)[k - 2]);
  };
  for (let k = 0; k < 6; k++) if (pressed & (1 << k)) { fire(k); padRepeat = now + 400; }
  if (held && held === (bits & padPrev & 0b111100) && now > padRepeat) {
    for (let k = 2; k < 6; k++) if (held & (1 << k)) fire(k);
    padRepeat = now + 120;
  }
  padPrev = bits;
}
requestAnimationFrame(pollNavPad);

if ("serviceWorker" in navigator && location.protocol === "https:" && !(globalThis as any).GBAndroid) navigator.serviceWorker.register("/sw.js").catch(() => {});

// Gradient for the active nav icon.
document.body.insertAdjacentHTML("beforeend", '<svg width="0" height="0" style="position:absolute"><defs><linearGradient id="navgrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b5cf6"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs></svg>');

boot();
