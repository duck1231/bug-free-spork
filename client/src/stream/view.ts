import type { Signaling } from "../api";
import { autoBitrate, RESOLUTIONS, type Quality, settings, targetQuality, update } from "../settings";
import { h, icon, segmented, toast, toggle } from "../ui";
import { GamepadPoller, type PadState } from "./gamepad";
import { type HostStatus, StreamSession, type StreamStats } from "./session";
import { TouchController } from "./touch";

// Characters typed on a phone's on-screen keyboard → physical key codes.
const CHAR_CODES: Record<string, [string, boolean?]> = {
  " ": ["Space"], "\n": ["Enter"], ".": ["Period"], ",": ["Comma"], "-": ["Minus"], "_": ["Minus", true], "=": ["Equal"], "+": ["Equal", true],
  "/": ["Slash"], "?": ["Slash", true], ";": ["Semicolon"], ":": ["Semicolon", true], "'": ["Quote"], '"': ["Quote", true], "!": ["Digit1", true],
  "@": ["Digit2", true], "#": ["Digit3", true], "$": ["Digit4", true], "%": ["Digit5", true], "&": ["Digit7", true], "*": ["Digit8", true],
  "(": ["Digit9", true], ")": ["Digit0", true], "[": ["BracketLeft"], "]": ["BracketRight"], "\\": ["Backslash"],
};
function charToKey(c: string): [string, boolean] | null {
  if (/^[a-z]$/.test(c)) return [`Key${c.toUpperCase()}`, false];
  if (/^[A-Z]$/.test(c)) return [`Key${c}`, true];
  if (/^[0-9]$/.test(c)) return [`Digit${c}`, false];
  const m = CHAR_CODES[c];
  return m ? [m[0], !!m[1]] : null;
}

export interface StreamOptions { hostId: string; hostName: string; gameId?: string; gameTitle?: string; onExit: () => void }

export function openStream(sig: Signaling, o: StreamOptions): () => void {
  const s = settings();
  const video = h("video", { autoplay: true, playsInline: true, disablePictureInPicture: true });
  (video as any).disableRemotePlayback = true;
  const statsEl = h("div", { class: "stats", style: { display: s.stream.showStats ? "" : "none" } }, "…");
  const statusEl = h("div", { class: "status-msg" });
  const menuBtn = h("button", { class: "menu-btn", "aria-label": "Stream menu" }, icon("menu"));
  const root = h("div", { class: "stream", tabIndex: -1 },
    video,
    h("div", { class: "overlay-top" }, statsEl, menuBtn),
    statusEl,
  );
  document.body.appendChild(root);
  root.focus();

  let lastStats: StreamStats | null = null;
  let hostStatus: HostStatus = {};
  let pads: string[] = [];
  let mouseMode = false;
  let menu: HTMLElement | null = null;
  let wakeLock: any = null;
  const gameKey = o.gameId ? `${o.hostId}/${o.gameId}` : undefined;

  const setStatus = (content: (Node | string)[] | null) => {
    statusEl.style.display = content ? "" : "none";
    if (content) statusEl.replaceChildren(...content);
  };
  setStatus([h("div", { class: "spinner" }), h("div", null, `Connecting to ${o.hostName}…`)]);

  // ---------------- session ----------------
  const session = new StreamSession(sig, o.hostId, o.gameId, targetQuality(), {
    onState: (st, detail) => {
      if (st === "connecting") setStatus([h("div", { class: "spinner" }), h("div", null, o.gameTitle ? `Starting ${o.gameTitle} on ${o.hostName}…` : `Connecting to ${o.hostName}…`)]);
      else if (st === "reconnecting") setStatus([h("div", { class: "spinner" }), h("div", null, "Reconnecting…"), h("div", { class: "small muted" }, detail ?? "")]);
      else if (st === "connected") {
        setStatus(null);
        (navigator as any).wakeLock?.request("screen").then((l: any) => (wakeLock = l)).catch(() => {});
      } else if (st === "ended") {
        setStatus([
          h("div", { style: { fontSize: "18px", fontWeight: "700" } }, "Stream ended"),
          h("div", { class: "muted" }, detail ?? ""),
          h("div", { class: "row", style: { justifyContent: "center" } },
            h("button", { class: "btn primary", onclick: () => { close(); openStream(sig, { ...o, gameId: undefined }); } }, "Reconnect"),
            h("button", { class: "btn", onclick: () => close() }, "Back to library")),
        ]);
      }
    },
    onTrack: (stream) => {
      if (video.srcObject !== stream) video.srcObject = stream;
      video.play().catch(() => {
        video.muted = true;
        video.play().catch(() => {});
        const b = h("button", { class: "btn", style: { position: "absolute", bottom: "16px", left: "16px", zIndex: "6" }, onclick: () => { video.muted = false; b.remove(); } }, "🔊 Tap for sound");
        root.appendChild(b);
      });
    },
    onStats: (st) => { lastStats = st; renderStats(); },
    onHostStatus: (st) => { hostStatus = st; renderStats(); },
    onEvent: (e) => {
      if (e.event === "game.error") toast(`Could not start the game: ${e.message}`, 6000);
      if (e.event === "stream.error") toast(`Capture error on the PC: ${e.message}`, 8000);
      if (e.event === "game.launched") toast(`${e.title} is starting…`);
    },
    onRumble: (i, strong, weak) => {
      if (!settings().controller.vibration) return;
      if (pads.length) poller.rumble(i, strong, weak);
      else if (settings().touch.haptics) navigator.vibrate?.(strong + weak > 0.2 ? 60 : 0);
    },
    onQualityChange: (q, reason) => { if (reason !== "settings") toast(`Quality adjusted: ${(q.bitrateKbps / 1000).toFixed(1)} Mbps (${reason})`); },
  });
  session.adaptive = s.stream.adaptive;

  const renderStats = () => {
    if (!settings().stream.showStats) return;
    const st = lastStats;
    const q = session.quality;
    const lines = st ? [
      `${st.width}×${st.height} @ ${Math.round(st.fps)} fps  ${st.codec}`,
      `Bitrate   ${(st.bitrateKbps / 1000).toFixed(1)} / ${(q.bitrateKbps / 1000).toFixed(0)} Mbps`,
      `Latency   ${st.rttMs ?? "—"} ms RTT`,
      `Loss      ${st.lossPct.toFixed(2)} %  (dropped ${st.framesDropped})`,
      `Decode    ${st.decodeMs?.toFixed(1) ?? "—"} ms  buffer ${st.jitterBufferMs?.toFixed(0) ?? "—"} ms`,
      `Network   ${st.connection}`,
      `Encoder   ${hostStatus.encoder ?? "—"}${hostStatus.hardware ? " (GPU)" : hostStatus.encoder ? " (CPU)" : ""}`,
      `Input     ${pads.length ? pads.join(", ") : touch.el.style.display === "none" ? "keyboard/mouse" : "touch controls"}`,
    ] : ["Waiting for video…"];
    statsEl.textContent = lines.join("\n");
  };

  // ---------------- input ----------------
  const sendPad = (i: number, p: PadState) => session.sendInput({ t: "g", i, b: p.b, a: p.a, lt: p.lt, rt: p.rt });
  const poller = new GamepadPoller();
  poller.deadzone = s.controller.deadzone;
  poller.swapAB = s.controller.swapAB;
  poller.onChange = (i, p) => sendPad(i, p);

  const kbInput = h("input", { class: "kb-input", type: "text", autocapitalize: "off", autocomplete: "off", spellcheck: false });
  const tapKey = (code: string, shift = false) => {
    if (shift) session.sendReliable({ t: "k", c: "ShiftLeft", d: true });
    session.sendReliable({ t: "k", c: code, d: true });
    session.sendReliable({ t: "k", c: code, d: false });
    if (shift) session.sendReliable({ t: "k", c: "ShiftLeft", d: false });
  };
  kbInput.addEventListener("beforeinput", (e: InputEvent) => {
    e.preventDefault();
    if (e.inputType === "deleteContentBackward") return tapKey("Backspace");
    if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") return tapKey("Enter");
    for (const ch of e.data ?? "") { const k = charToKey(ch); if (k) tapKey(k[0], k[1]); }
  });
  kbInput.addEventListener("keydown", (e) => {
    if (["Backspace", "Enter", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) { e.preventDefault(); tapKey(e.code || e.key); }
  });
  root.appendChild(kbInput);

  const touch = new TouchController({
    onPad: (p) => sendPad(0, p),
    onMouseMove: (dx, dy) => session.sendInput({ t: "m", x: dx, y: dy }),
    onMouseButton: (b, d) => session.sendReliable({ t: "mb", b, d }),
    onKeyboard: () => { kbInput.focus(); },
    onMouseMode: () => { mouseMode = !mouseMode; toast(mouseMode ? "Mouse mode: drag to move, tap to click, two-finger tap to right-click" : "Mouse mode off"); },
  }, gameKey);
  root.insertBefore(touch.el, statusEl);

  const hasTouch = matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0;
  const updateTouchVisibility = () => {
    const mode = settings().touch.mode;
    touch.setVisible(touch.isEditing || mode === "always" || (mode === "auto" && hasTouch && pads.length === 0));
  };
  poller.onConnection = (list) => {
    const had = pads.length;
    pads = list;
    if (list.length > had) toast(`${list[list.length - 1]} connected`);
    updateTouchVisibility();
    renderStats();
  };
  poller.start();
  updateTouchVisibility();
  if (hasTouch && poller.connected().length === 0 && settings().touch.mode === "auto") {
    toast("Tip: connect a controller for the best experience. Touch controls are on.", 5000);
  }

  // Physical keyboard & mouse (desktop, Android TV with keyboard, iPad with keyboard).
  const onKey = (e: KeyboardEvent) => {
    if (menu || document.activeElement === kbInput || touch.isEditing) return;
    if (e.ctrlKey && e.shiftKey && e.code === "KeyM") { e.preventDefault(); if (e.type === "keydown") toggleMenu(); return; }
    if (!e.code || e.repeat) { e.preventDefault(); return; }
    e.preventDefault();
    session.sendReliable({ t: "k", c: e.code, d: e.type === "keydown" });
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKey);
  const onBlur = () => ["ShiftLeft", "ControlLeft", "AltLeft", "MetaLeft"].forEach((c) => session.sendReliable({ t: "k", c, d: false }));
  window.addEventListener("blur", onBlur);

  video.addEventListener("mousedown", (e) => {
    if (document.pointerLockElement !== video) { video.requestPointerLock?.(); return; }
    session.sendReliable({ t: "mb", b: e.button === 2 ? 2 : e.button === 1 ? 1 : 0, d: true });
  });
  video.addEventListener("mouseup", (e) => { if (document.pointerLockElement === video) session.sendReliable({ t: "mb", b: e.button === 2 ? 2 : e.button === 1 ? 1 : 0, d: false }); });
  video.addEventListener("contextmenu", (e) => e.preventDefault());
  const onMouseMove = (e: MouseEvent) => { if (document.pointerLockElement === video && (e.movementX || e.movementY)) session.sendInput({ t: "m", x: e.movementX, y: e.movementY }); };
  document.addEventListener("mousemove", onMouseMove);
  video.addEventListener("wheel", (e) => { e.preventDefault(); session.sendReliable({ t: "w", y: Math.round(e.deltaY) }); }, { passive: false });

  // Touch mouse mode on the video surface.
  const touches = new Map<number, { x: number; y: number; t: number; moved: number }>();
  video.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch" && mouseMode) touches.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 }); });
  video.addEventListener("pointermove", (e) => {
    const tp = touches.get(e.pointerId);
    if (!tp) return;
    const dx = e.clientX - tp.x, dy = e.clientY - tp.y;
    tp.x = e.clientX; tp.y = e.clientY; tp.moved += Math.abs(dx) + Math.abs(dy);
    if (touches.size === 2) session.sendReliable({ t: "w", y: Math.round(-dy * 4) });
    else session.sendInput({ t: "m", x: Math.round(dx * 1.8), y: Math.round(dy * 1.8) });
  });
  const touchEnd = (e: PointerEvent) => {
    const tp = touches.get(e.pointerId);
    if (!tp) return;
    const n = touches.size;
    touches.delete(e.pointerId);
    if (performance.now() - tp.t < 220 && tp.moved < 10) {
      const b = n >= 2 ? 2 : 0;
      session.sendReliable({ t: "mb", b, d: true });
      setTimeout(() => session.sendReliable({ t: "mb", b, d: false }), 40);
    }
  };
  video.addEventListener("pointerup", touchEnd);
  video.addEventListener("pointercancel", touchEnd);

  // ---------------- menu ----------------
  const applyQuality = (q: Quality) => session.setQuality(q);
  const toggleMenu = () => {
    if (menu) { menu.remove(); menu = null; return; }
    const st = settings().stream;
    const resOpts = (Object.keys(RESOLUTIONS) as (keyof typeof RESOLUTIONS)[]).map((r) => ({ value: r, label: r }));
    menu = h("div", { class: "sheet fade-in" },
      h("div", { class: "spread" }, h("b", null, o.gameTitle ?? o.hostName), h("button", { class: "icon-btn", onclick: toggleMenu, "aria-label": "Close menu" }, icon("x"))),
      h("div", { class: "small muted" }, hostStatus.game ? `Running: ${hostStatus.game}` : o.hostName),
      h("h3", null, "Quality"),
      segmented(resOpts, st.resolution, (r) => { update((x) => { x.stream.resolution = r; }); applyQuality(targetQuality()); }),
      h("div", { style: { height: "8px" } }),
      segmented([{ value: 30, label: "30 fps" }, { value: 60, label: "60 fps" }, { value: 120, label: "120 fps" }], st.fps, (f) => { update((x) => { x.stream.fps = f as 30 | 60 | 120; }); applyQuality(targetQuality()); }),
      h("div", { class: "small muted", style: { marginTop: "6px" } }, `Target ${(targetQuality().bitrateKbps / 1000).toFixed(0)} Mbps (auto ${(autoBitrate(st.resolution, st.fps) / 1000).toFixed(0)}). Changing quality briefly restarts the encoder; your game keeps running.`),
      toggle("Automatic quality", st.adaptive, (v) => { update((x) => { x.stream.adaptive = v; }); session.adaptive = v; }, "Lower bitrate on packet loss"),
      toggle("Battery saver", st.batterySaver, (v) => { update((x) => { x.stream.batterySaver = v; }); applyQuality(targetQuality()); }, "720p, 30 fps"),
      toggle("Performance overlay", st.showStats, (v) => { update((x) => { x.stream.showStats = v; }); statsEl.style.display = v ? "" : "none"; renderStats(); }),
      h("h3", null, "Controls"),
      h("button", { class: "btn", onclick: () => { toggleMenu(); touch.startEditing(root); updateTouchVisibility(); } }, icon("edit"), "Customize touch controls"),
      h("button", { class: "btn", onclick: () => { update((x) => { x.touch.mode = touch.el.style.display === "none" ? "always" : "never"; }); updateTouchVisibility(); toggleMenu(); } }, icon("gamepad"), touch.el.style.display === "none" ? "Show touch controls" : "Hide touch controls"),
      h("button", { class: "btn", onclick: () => { toggleMenu(); kbInput.focus(); } }, icon("keyboard"), "Keyboard"),
      h("button", { class: "btn", onclick: () => { mouseMode = !mouseMode; toggleMenu(); toast(mouseMode ? "Mouse mode on" : "Mouse mode off"); } }, icon("mouse"), mouseMode ? "Mouse mode: on" : "Mouse mode: off"),
      h("button", { class: "btn", onclick: () => { toggleMenu(); fullscreen(); } }, "⛶ Fullscreen"),
      h("h3", null, "Session"),
      h("button", { class: "btn danger", onclick: () => { if (confirm("Close the game on your PC? Unsaved progress may be lost.")) { session.sendControl({ t: "close-game" }); toggleMenu(); toast("Closing game…"); } } }, icon("power"), "Close game on PC"),
      h("button", { class: "btn", onclick: () => close() }, icon("x"), "Disconnect (game keeps running)"),
    );
    root.appendChild(menu);
  };
  menuBtn.addEventListener("click", toggleMenu);

  const fullscreen = async () => {
    try {
      await root.requestFullscreen?.({ navigationUI: "hide" } as any);
      await (screen.orientation as any)?.lock?.("landscape");
    } catch { /* iOS Safari has no element fullscreen; PWA mode is fullscreen already */ }
  };
  fullscreen();

  // Holding Select + Start on a controller opens the menu.
  let comboHeld = false;
  const guideTimer = window.setInterval(() => {
    const held = poller.connected().some((g) => g.buttons[8]?.pressed && g.buttons[9]?.pressed);
    if (held && !comboHeld) toggleMenu();
    comboHeld = held;
  }, 100);

  session.start().catch((e) => setStatus([h("div", null, `Could not start: ${e}`)]));

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    session.stop();
    poller.stop();
    touch.destroy();
    clearInterval(guideTimer);
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("keyup", onKey);
    window.removeEventListener("blur", onBlur);
    document.removeEventListener("mousemove", onMouseMove);
    if (document.pointerLockElement) document.exitPointerLock();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    wakeLock?.release?.();
    root.remove();
    o.onExit();
  }
  return close;
}
