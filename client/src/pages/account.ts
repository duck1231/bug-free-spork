import { api, chooseComputer, inAndroidApp, signOut } from "../api";
import { empty, hostRow, live, type Page } from "../components";
import { settings, update } from "../settings";
import { store } from "../store";
import { h, icon, segmented, slider, timeAgo, toast, toggle } from "../ui";

export function computersPage(prefillCode?: string): Page {
  const err = h("div", { class: "error", role: "alert" });
  const code = h("input", { type: "text", inputMode: "numeric", autocomplete: "one-time-code", class: "code-input", maxLength: 9, placeholder: "0000 0000", value: prefillCode ?? "" });
  const pairBtn = h("button", { class: "btn primary", type: "submit" }, "Pair computer");
  const form = h("form", { class: "card stack", onsubmit: async (e: Event) => {
    e.preventDefault();
    err.textContent = "";
    pairBtn.disabled = true;
    try {
      const r = await api("POST", "/api/hosts/pair", { code: code.value });
      code.value = "";
      toast(`${r.name} is paired!`);
      await store.refresh();
      history.replaceState(null, "", "#/computers");
    } catch (x: any) {
      err.textContent = x.message;
    } finally {
      pairBtn.disabled = false;
    }
  } },
    h("b", null, "Add a computer"),
    h("ol", { class: "small muted", style: { margin: 0, paddingLeft: "18px" } },
      h("li", null, "Install GameBridge Host on your gaming PC."),
      h("li", null, h("span", null, "Run "), h("code", null, `gamebridge-host pair -server ${location.origin}`)),
      h("li", null, "Enter the 8-digit code, or scan the QR code it shows with your phone's camera.")),
    code, err, pairBtn);

  const list = live(() => {
    if (!store.hosts.length) return [empty("pc", "No computers yet", "Pair your first PC with the form above.")];
    return [h("div", { class: "card list" }, store.hosts.map((x) => h("div", { class: "stack" },
      hostRow(x),
      h("div", { class: "row" },
        x.online ? h("a", { class: "btn", href: `#/stream/${x.id}` }, icon("pc"), "Stream desktop") : null,
        x.online ? h("button", { class: "btn", onclick: () => api("POST", `/api/hosts/${x.id}/rescan`).then(() => toast("Rescanning games…")).catch((e) => toast(e.message)) }, icon("refresh"), "Rescan games") : null,
        x.online && x.status?.currentGame ? h("button", { class: "btn", onclick: () => api("POST", `/api/hosts/${x.id}/close-game`).then(() => toast("Closing game…")).catch((e) => toast(e.message)) }, icon("power"), "Close game") : null,
        h("button", { class: "btn", onclick: async () => {
          const name = prompt("Rename computer", x.name)?.trim();
          if (name) { await api("PATCH", `/api/hosts/${x.id}`, { name }).catch((e) => toast(e.message)); store.refresh(); }
        } }, icon("edit"), "Rename"),
        h("button", { class: "btn danger", onclick: async () => {
          if (!confirm(`Remove ${x.name}? It will no longer accept connections from your account until paired again.`)) return;
          await api("DELETE", `/api/hosts/${x.id}`).catch((e) => toast(e.message));
          store.refresh();
        } }, "Remove")),
      x.status?.encoders?.length ? h("div", { class: "small muted" }, `Encoders: ${x.status.encoders.join(", ")}${x.status.otherCodecs?.length ? ` · also detected: ${x.status.otherCodecs.join(", ")}` : ""}`) : null,
    )))];
  });
  if (prefillCode) setTimeout(() => pairBtn.focus());
  return {
    el: h("div", { class: "stack" }, h("h1", null, "Computers"), form, h("h2", null, "Your computers"), list.el,
      h("p", { class: "small muted" }, "Wake-on-LAN is not available yet: browsers cannot send the magic packet. Keep the PC on (or set it to wake on a schedule) and enable “start with Windows” for the host.")),
    destroy: list.destroy,
  };
}

export function settingsPage(): Page {
  const render = () => {
    const s = settings();
    return [
      h("h1", null, "Settings"),
      h("h2", null, "Streaming"),
      h("div", { class: "card" },
        h("div", { class: "small muted", style: { marginBottom: "8px" } }, "Resolution"),
        segmented([{ value: "720p", label: "720p" }, { value: "1080p", label: "1080p" }, { value: "1440p", label: "1440p" }, { value: "4k", label: "4K" }], s.stream.resolution, (v) => update((x) => { x.stream.resolution = v; })),
        h("div", { class: "small muted", style: { margin: "14px 0 8px" } }, "Frame rate"),
        segmented([{ value: 30, label: "30" }, { value: 60, label: "60" }, { value: 120, label: "120" }], s.stream.fps, (v) => update((x) => { x.stream.fps = v as 30 | 60 | 120; })),
        slider("Bitrate", s.stream.bitrateKbps, 0, 80000, 1000, (v) => (v ? `${v / 1000} Mbps` : "Automatic"), (v) => update((x) => { x.stream.bitrateKbps = v; })),
        toggle("Automatic quality", s.stream.adaptive, (v) => update((x) => { x.stream.adaptive = v; }), "Lowers bitrate when packets are lost (mobile networks)"),
        toggle("Battery saver", s.stream.batterySaver, (v) => update((x) => { x.stream.batterySaver = v; }), "Caps the stream at 720p / 30 fps / 6 Mbps"),
        toggle("Show performance overlay", s.stream.showStats, (v) => update((x) => { x.stream.showStats = v; })),
        h("p", { class: "small muted" }, "4K, 120 fps, HEVC and AV1 depend on your PC's GPU, your device and your connection. GameBridge currently streams H.264.")),
      h("h2", null, "Physical controller"),
      h("div", { class: "card" },
        slider("Stick dead zone", s.controller.deadzone, 0, 0.4, 0.01, (v) => `${Math.round(v * 100)} %`, (v) => update((x) => { x.controller.deadzone = v; })),
        toggle("Vibration", s.controller.vibration, (v) => update((x) => { x.controller.vibration = v; }), "When the game and browser support it"),
        toggle("Swap A/B (Nintendo layout)", s.controller.swapAB, (v) => update((x) => { x.controller.swapAB = v; }))),
      h("h2", null, "Touch controls"),
      h("div", { class: "card" },
        h("div", { class: "small muted", style: { marginBottom: "8px" } }, "Show touch controls"),
        segmented([{ value: "auto", label: "When no controller" }, { value: "always", label: "Always" }, { value: "never", label: "Never" }], s.touch.mode, (v) => update((x) => { x.touch.mode = v; })),
        slider("Transparency", s.touch.opacity, 0.2, 1, 0.05, (v) => `${Math.round(v * 100)} %`, (v) => update((x) => { x.touch.opacity = v; })),
        slider("Button size", s.touch.scale, 0.6, 1.6, 0.05, (v) => `${Math.round(v * 100)} %`, (v) => update((x) => { x.touch.scale = v; })),
        toggle("Haptic feedback", s.touch.haptics, (v) => update((x) => { x.touch.haptics = v; })),
        h("p", { class: "small muted" }, "To move, resize or hide individual buttons, open the stream menu while playing and choose “Customize touch controls”. Layouts can be saved per game."),
        Object.keys(s.touch.layouts).length ? h("button", { class: "btn", onclick: () => { update((x) => { x.touch.layouts = {}; }); toast("Touch layouts reset"); store.emit(); } }, "Reset all touch layouts") : null),
      h("p", { class: "small muted" }, "Settings sync to your account and apply on all your devices."),
    ];
  };
  return live(render);
}

export function profilePage(): Page {
  const devicesEl = h("div", { class: "card list" }, h("div", { class: "muted" }, "Loading…"));
  const logsEl = h("div", { class: "card list small" });
  const loadDevices = async () => {
    const devs = await api<any[]>("GET", "/api/devices");
    devicesEl.replaceChildren(...devs.map((d) => h("div", { class: "spread" },
      h("div", null, h("b", null, d.name), d.current ? h("span", { class: "chip ok", style: { marginLeft: "8px" } }, "This device") : null,
        h("div", { class: "small muted" }, `${d.platform} · active ${timeAgo(d.lastSeenAt)}${d.lastIp ? ` · ${d.lastIp}` : ""}`)),
      d.current ? null : h("button", { class: "btn danger", onclick: async () => {
        await api("DELETE", `/api/devices/${d.id}`).catch((e) => toast(e.message));
        toast(`${d.name} signed out`);
        loadDevices();
      } }, "Sign out"))));
  };
  const loadLogs = async () => {
    const logs = await api<any[]>("GET", "/api/logs");
    const names: Record<string, string> = { "session.start": "Started streaming", "session.end": "Stream ended", login: "Signed in", "login.failed": "Failed sign-in", logout: "Signed out",
      "host.paired": "Computer paired", "host.revoked": "Computer removed", "device.revoked": "Device signed out", "host.online": "Computer came online", "pair.failed": "Wrong pairing code", "game.close": "Closed game" };
    logsEl.replaceChildren(...(logs.length ? logs.slice(0, 30).map((l) => h("div", { class: "spread" },
      h("span", null, names[l.event] ?? l.event, l.host ? ` · ${l.host}` : "", l.device ? ` · ${l.device}` : "", l.detail?.reason ? ` (${l.detail.reason})` : ""),
      h("span", { class: "muted" }, timeAgo(l.at)))) : [h("div", { class: "muted" }, "No activity yet")]));
  };
  loadDevices().catch(() => {});
  loadLogs().catch(() => {});
  const me = store.me!;
  const nameInput = h("input", { type: "text", value: me.displayName, maxLength: 60 });
  const pwCur = h("input", { type: "password", autocomplete: "current-password", placeholder: "Current password" });
  const pwNew = h("input", { type: "password", autocomplete: "new-password", placeholder: "New password (10+ characters)" });
  return {
    el: h("div", { class: "stack" },
      h("h1", null, "Profile"),
      h("div", { class: "card stack" },
        h("div", null, h("div", { class: "small muted" }, "Signed in as"), h("b", null, me.email), me.providers.length ? h("span", { class: "chip", style: { marginLeft: "8px" } }, me.providers.join(", ")) : null),
        h("label", { class: "field" }, h("span", null, "Display name"), nameInput),
        h("button", { class: "btn", onclick: async () => { await api("PATCH", "/api/me", { displayName: nameInput.value }).then(() => toast("Saved")).catch((e) => toast(e.message)); me.displayName = nameInput.value; store.emit(); } }, "Save name")),
      h("h2", null, "Password"),
      h("div", { class: "card stack" },
        me.hasPassword ? pwCur : h("div", { class: "small muted" }, "You sign in with Google/Apple. You can also set a password."), pwNew,
        h("button", { class: "btn", onclick: async () => {
          try {
            const r = await api("POST", "/api/me/password", { currentPassword: pwCur.value, newPassword: pwNew.value });
            toast(`Password changed. ${r.signedOut} other device(s) signed out.`);
            pwCur.value = pwNew.value = "";
            loadDevices();
          } catch (e: any) { toast(e.message); }
        } }, "Change password")),
      h("h2", null, "Devices signed in"), devicesEl,
      h("h2", null, "Recent activity"), logsEl,
      inAndroidApp ? h("button", { class: "btn", style: { marginTop: "24px" }, onclick: () => chooseComputer() }, "Connect to a different GameBridge PC") : null,
      h("button", { class: "btn danger", style: { marginTop: "24px" }, onclick: () => signOut() }, "Sign out of this device")),
  };
}
