import type { Game } from "../api";
import { available, cover, empty, gameCard, hostRow, live, type Page, platformName } from "../components";
import { settings, update } from "../settings";
import { store } from "../store";
import { h, hours, icon, segmented, timeAgo, toast } from "../ui";

const byRecent = (a: Game, b: Game) => (b.lastPlayed ?? "").localeCompare(a.lastPlayed ?? "");

export function homePage(): Page {
  return live(() => {
    const name = store.me?.displayName ?? "";
    const recent = store.games.filter((g) => g.lastPlayed).sort(byRecent).slice(0, 12);
    const favs = store.games.filter((g) => g.favorite);
    const online = store.hosts.filter((x) => x.online);
    const rail = (list: Game[]) => h("div", { class: "rail" }, list.map((g) => gameCard(g)));
    const playingNow = store.hosts.flatMap((hst) => {
      const g = hst.status?.currentGame ? store.find(hst.id, hst.status.currentGame) : undefined;
      return g ? [g] : [];
    });
    if (!store.hosts.length) {
      return [
        h("h1", null, `Welcome${name ? `, ${name}` : ""}!`),
        empty("pc", "Add your gaming PC", "Install GameBridge Host on your PC, run it, and enter the pairing code here.", h("a", { class: "btn primary", href: "#/computers" }, icon("plus"), "Add computer")),
      ];
    }
    return [
      h("div", { class: "spread" }, h("h1", null, `Hi${name ? ` ${name}` : ""}`), h("span", { class: "chip" }, `${online.length}/${store.hosts.length} computers online`)),
      playingNow.length ? h("section", null, h("h2", null, "Continue playing"), rail(playingNow)) : null,
      h("section", null, h("h2", null, playingNow.length ? "Recently played" : "Continue playing"),
        recent.length ? rail(recent) : h("p", { class: "muted" }, "Games you play will show up here.")),
      favs.length ? h("section", null, h("h2", null, "Favorites"), rail(favs)) : null,
      h("section", null, h("h2", null, "Computers"),
        h("div", { class: "card list" }, store.hosts.map((x) => hostRow(x, x.online ? h("a", { class: "btn", href: `#/stream/${x.id}`, "data-key": `desk:${x.id}` }, icon("pc"), "Desktop") : null)))),
      store.games.length > recent.length ? h("section", null, h("h2", null, "Your library"), rail(store.games.filter(available).slice(0, 20))) : null,
    ];
  });
}

// ---------------------------------------------------------------------------

let q = "", platform = "all", sort: "az" | "recent" | "playtime" = "az", installedOnly = false, favOnly = false;

function filtered(kind: "pc" | "retro" | "all"): Game[] {
  const needle = q.trim().toLowerCase();
  let list = store.games.filter((g) => (kind === "all" || g.kind === kind) && (platform === "all" || g.platform === platform) &&
    (!installedOnly || available(g)) && (!favOnly || g.favorite) && (!needle || g.title.toLowerCase().includes(needle)));
  if (sort === "recent") list = list.sort(byRecent);
  else if (sort === "playtime") list = list.sort((a, b) => b.playtimeMinutes - a.playtimeMinutes);
  return list;
}

export function gamesPage(): Page {
  const grid = live(() => {
    const list = filtered("pc");
    if (!store.games.length) return [empty("games", "No games yet", "When your PC is online, GameBridge scans Steam, Epic, GOG, Ubisoft Connect, your manual games and emulators.", h("a", { class: "btn", href: "#/computers" }, "Manage computers"))];
    if (!list.length) return [empty("search", "No matches", "Try a different search or filter.")];
    return [h("div", { class: "grid" }, list.map((g) => gameCard(g)))];
  });
  const search = h("input", { type: "search", placeholder: "Search games", value: q, oninput: () => { q = search.value; store.emit(); } });
  const platforms = () => ["all", ...new Set(store.games.filter((g) => g.kind === "pc").map((g) => g.platform))];
  const platformSel = h("select", { onchange: () => { platform = platformSel.value; store.emit(); } });
  const fillPlatforms = () => platformSel.replaceChildren(...platforms().map((p) => h("option", { value: p, selected: p === platform }, p === "all" ? "All platforms" : platformName(p))));
  fillPlatforms();
  const unsub = store.subscribe(fillPlatforms);
  return {
    el: h("div", null,
      h("div", { class: "spread" }, h("h1", null, "My Games"), h("span", { class: "chip" }, `${store.games.filter((g) => g.kind === "pc").length} games`)),
      h("div", { class: "row", style: { margin: "16px 0" } },
        h("div", { style: { flex: "2 1 220px" } }, search),
        h("div", { style: { flex: "1 1 150px" } }, platformSel),
        segmented([{ value: "az", label: "A–Z" }, { value: "recent", label: "Recent" }, { value: "playtime", label: "Playtime" }], sort, (v) => { sort = v; store.emit(); }),
        segmented([{ value: "all", label: "All" }, { value: "ready", label: "Ready to play" }, { value: "fav", label: "♥" }], favOnly ? "fav" : installedOnly ? "ready" : "all",
          (v) => { installedOnly = v === "ready"; favOnly = v === "fav"; store.emit(); })),
      grid.el),
    destroy: () => { grid.destroy?.(); unsub(); },
  };
}

export function retroPage(): Page {
  return live(() => {
    const retro = store.games.filter((g) => g.kind === "retro");
    const header = h("div", { class: "spread" }, h("h1", null, "Retro Gaming"), h("span", { class: "chip" }, `${retro.length} games`));
    if (!retro.length) {
      return [header, empty("retro", "No retro games found",
        "Add an emulator (RetroArch, Dolphin, PCSX2, PPSSPP, RPCS3, DuckStation, melonDS or mGBA) and the folders with your own game files to the host's config, then rescan. GameBridge never provides ROMs, BIOS or firmware.",
        h("a", { class: "btn", href: "#/computers" }, "Computers"))];
    }
    const systems = [...new Set(retro.map((g) => g.system ?? "Other"))].sort();
    return [header, ...systems.map((sys) => h("section", null, h("h2", null, sys), h("div", { class: "rail" }, retro.filter((g) => (g.system ?? "Other") === sys).map((g) => gameCard(g)))))];
  });
}

export function gamePage(hostId: string, gameId: string, play: (g: Game) => void): Page {
  return live(() => {
    const g = store.find(hostId, gameId);
    if (!g) return [empty("games", "Game not found", "It may have been uninstalled or the PC was removed.", h("a", { class: "btn", href: "#/games" }, "Back to My Games"))];
    const host = store.hosts.find((x) => x.id === hostId);
    const running = host?.status?.currentGame === g.id;
    const canPlay = available(g);
    const s = settings();
    const playBtn = h("button", { class: "btn primary big", disabled: !canPlay, "data-key": "play", onclick: () => play(g) }, icon("play"), running ? "Resume" : "Play");
    setTimeout(() => { if (!document.activeElement || document.activeElement === document.body) playBtn.focus(); });
    return [
      h("div", { class: "hero fade-in" },
        h("div", { class: "bg", style: g.artwork ? { backgroundImage: `url("${g.artwork}")` } : { background: "var(--grad)" } }),
        h("div", { class: "content" },
          cover(g),
          h("div", { class: "stack", style: { flex: "1", minWidth: "240px" } },
            h("div", { class: "row" }, h("span", { class: "platform" }, platformName(g.platform)), g.system ? h("span", { class: "chip" }, g.system) : null,
              running ? h("span", { class: "chip ok" }, "Running now") : null),
            h("h1", null, g.title),
            h("div", { class: "row" }, playBtn,
              h("button", { class: "btn", "data-key": "fav", onclick: () => store.toggleFavorite(g).catch((e) => toast(e.message)) }, icon(g.favorite ? "heartFill" : "heart"), g.favorite ? "Favorited" : "Favorite"),
              running ? h("button", { class: "btn danger", onclick: async () => {
                if (!confirm(`Close ${g.title} on ${g.hostName}?`)) return;
                const { api } = await import("../api");
                api("POST", `/api/hosts/${hostId}/close-game`).then(() => toast("Closing game…")).catch((e) => toast(e.message));
              } }, icon("power"), "Close") : null),
            !canPlay ? h("div", { class: "small", style: { color: "var(--warn)" } }, !g.installed ? "This game isn't installed on the PC." : `${g.hostName} is offline. Start GameBridge Host on it (or turn it on) to play.`) : null))),
      h("h2", null, "Details"),
      h("div", { class: "stat-grid" },
        h("div", { class: "stat" }, h("span", { class: "small muted" }, "Computer"), h("b", null, g.hostName)),
        h("div", { class: "stat" }, h("span", { class: "small muted" }, "Playtime"), h("b", null, hours(g.playtimeMinutes))),
        h("div", { class: "stat" }, h("span", { class: "small muted" }, "Last played"), h("b", null, timeAgo(g.lastPlayed))),
        h("div", { class: "stat" }, h("span", { class: "small muted" }, "Status"), h("b", null, canPlay ? "Ready to stream" : g.installed ? "PC offline" : "Not installed"))),
      h("h2", null, "Streaming"),
      h("div", { class: "card stack" },
        h("div", { class: "small muted" }, "Applies to all games. You can also change quality during play from the stream menu."),
        segmented([{ value: "720p", label: "720p" }, { value: "1080p", label: "1080p" }, { value: "1440p", label: "1440p" }, { value: "4k", label: "4K" }], s.stream.resolution, (v) => update((x) => { x.stream.resolution = v; })),
        segmented([{ value: 30, label: "30 fps" }, { value: 60, label: "60 fps" }, { value: 120, label: "120 fps" }], s.stream.fps, (v) => update((x) => { x.stream.fps = v as 30 | 60 | 120; }))),
      h("h2", null, "Controller"),
      h("div", { class: "card stack" },
        h("div", { class: "small muted" }, `Touch layout: ${s.touch.layouts[`${hostId}/${gameId}`] ? "custom for this game" : "default"}. Customize it from the stream menu → “Customize touch controls” → “Save for this game”.`),
        s.touch.layouts[`${hostId}/${gameId}`] ? h("button", { class: "btn", onclick: () => { update((x) => { delete x.touch.layouts[`${hostId}/${gameId}`]; }); store.emit(); } }, "Use default layout for this game") : null,
        h("a", { class: "btn", href: "#/settings" }, icon("gamepad"), "Controller settings")),
    ];
  });
}
