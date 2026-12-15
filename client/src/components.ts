import type { Game, Host } from "./api";
import { store } from "./store";
import { h, icon, timeAgo } from "./ui";

export interface Page { el: HTMLElement; destroy?: () => void }

/** A container that re-renders whenever the store changes. */
export function live(render: () => (Node | null)[], tag: "div" | "section" = "div", cls = ""): Page {
  const el = h(tag, { class: cls });
  const draw = () => {
    // Keep focus position (controller/TV navigation) across re-renders.
    const focusKey = (document.activeElement as HTMLElement | null)?.dataset?.key;
    el.replaceChildren(...render().filter((x): x is Node => !!x));
    if (focusKey) (el.querySelector(`[data-key="${CSS.escape(focusKey)}"]`) as HTMLElement | null)?.focus();
  };
  draw();
  return { el, destroy: store.subscribe(draw) };
}

const PLATFORM_NAMES: Record<string, string> = {
  steam: "Steam", epic: "Epic", gog: "GOG", ubisoft: "Ubisoft", ea: "EA", battlenet: "Battle.net", xbox: "Xbox", rockstar: "Rockstar",
  itch: "itch.io", manual: "PC", retroarch: "RetroArch", dolphin: "Dolphin", pcsx2: "PCSX2", ppsspp: "PPSSPP", rpcs3: "RPCS3",
  duckstation: "DuckStation", melonds: "melonDS", mgba: "mGBA",
};
export const platformName = (p: string) => PLATFORM_NAMES[p] ?? p;

function hue(s: string): number {
  let x = 0;
  for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  return x % 360;
}

export function cover(g: Pick<Game, "title" | "artwork" | "id">): HTMLElement {
  const hh = hue(g.title);
  const fallback = h("div", { class: "fallback", style: { background: `linear-gradient(160deg, hsl(${hh} 55% 38%), hsl(${(hh + 60) % 360} 60% 18%))` } }, g.title);
  const c = h("div", { class: "cover" }, fallback);
  if (g.artwork) {
    const img = h("img", { src: g.artwork, alt: "", loading: "lazy", decoding: "async" });
    img.onload = () => fallback.remove();
    img.onerror = () => img.remove();
    c.appendChild(img);
  }
  return c;
}

export const gameHref = (g: Game) => `#/game/${g.hostId}/${encodeURIComponent(g.id)}`;
export const available = (g: Game) => g.hostOnline && g.installed;

export function gameCard(g: Game, sub?: string): HTMLElement {
  const c = cover(g);
  c.appendChild(h("div", { class: "badges" },
    h("span", { class: "platform" }, platformName(g.platform)),
    g.favorite ? h("span", { class: "fav" }, icon("heartFill")) : null));
  return h("a", { class: `game fade-in ${available(g) ? "" : "unavailable"}`, href: gameHref(g), "data-key": `g:${g.hostId}:${g.id}`, title: g.title },
    c,
    h("div", { class: "title" }, g.title),
    h("div", { class: "sub" }, sub ?? (!g.installed ? "Not installed" : !g.hostOnline ? `${g.hostName} · offline` : g.lastPlayed ? timeAgo(g.lastPlayed) : g.system ?? g.hostName)));
}

export function hostRow(hst: Host, actions?: Node | null): HTMLElement {
  const st = hst.status ?? {};
  const playing = st.currentGame ? store.games.find((g) => g.hostId === hst.id && g.id === st.currentGame)?.title : null;
  return h("div", { class: "pc" },
    h("div", { class: "ico" }, icon("pc")),
    h("div", { style: { flex: "1", minWidth: "0" } },
      h("div", { class: "row", style: { gap: "8px" } }, h("b", null, hst.name), h("span", { class: `dot ${hst.online ? "on" : ""}` })),
      h("div", { class: "small muted" },
        hst.online ? (playing ? `Playing ${playing}` : st.streaming ? "Streaming" : "Online") : `Offline · last seen ${timeAgo(hst.lastSeenAt)}`,
        ` · ${hst.games} games`,
        st.encoder ? ` · ${st.encoder}${st.hardwareEncoding ? " (GPU)" : ""}` : "")),
    actions ?? null);
}

export function empty(iconName: Parameters<typeof icon>[0], title: string, text: string, action?: Node): HTMLElement {
  return h("div", { class: "empty fade-in" }, icon(iconName), h("h3", { style: { margin: "12px 0 6px", color: "var(--text)" } }, title), h("p", null, text), action ?? null);
}
