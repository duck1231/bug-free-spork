import { h, toast } from "../ui";
import { type ControlId, DEFAULT_LAYOUT, type Layout, layoutFor, settings, update } from "../settings";
import { BTN, type PadState } from "./gamepad";

const LABELS: Partial<Record<ControlId, string>> = {
  a: "A", b: "B", x: "X", y: "Y", l1: "L1", l2: "L2", r1: "R1", r2: "R2", start: "☰", select: "⧉", keyboard: "⌨", mouse: "🖱", touchpad: "Touchpad",
};
const BUTTON_BITS: Partial<Record<ControlId, number>> = {
  a: BTN.A, b: BTN.B, x: BTN.X, y: BTN.Y, l1: BTN.LB, r1: BTN.RB, l2: BTN.LT, r2: BTN.RT, start: BTN.START, select: BTN.BACK,
};

export interface TouchCallbacks {
  onPad: (s: PadState) => void;
  onMouseMove: (dx: number, dy: number) => void;
  onMouseButton: (b: number, down: boolean) => void;
  onKeyboard: () => void;
  onMouseMode: () => void;
}

/** On-screen controller. Multi-touch via Pointer Events with per-control pointer capture. */
export class TouchController {
  el = h("div", { class: "touch" });
  private state: PadState = { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 };
  private layout: Layout;
  private nodes = new Map<ControlId, HTMLElement>();
  private editing = false;
  private selected: ControlId | null = null;
  private bar: HTMLElement | null = null;
  private resendTimer?: number;

  constructor(private cb: TouchCallbacks, private gameKey?: string) {
    this.layout = layoutFor(gameKey);
    this.render();
    // Resend state periodically while anything is held (input channel is unreliable).
    this.resendTimer = window.setInterval(() => { if (this.state.b || this.state.a.some((v) => v) ) this.emit(); }, 200);
  }

  setVisible(v: boolean): void { this.el.style.display = v ? "" : "none"; }

  private emit(): void { this.cb.onPad({ ...this.state, a: [...this.state.a] as PadState["a"] }); }

  private haptic(): void { if (settings().touch.haptics) navigator.vibrate?.(8); }

  private setBit(bit: number, on: boolean): void {
    const before = this.state.b;
    this.state.b = on ? this.state.b | (1 << bit) : this.state.b & ~(1 << bit);
    if (bit === BTN.LT) this.state.lt = on ? 1 : 0;
    if (bit === BTN.RT) this.state.rt = on ? 1 : 0;
    if (before !== this.state.b) {
      if (on) this.haptic();
      this.emit();
    }
  }

  render(): void {
    const s = settings().touch;
    this.el.replaceChildren();
    this.nodes.clear();
    this.el.style.opacity = String(s.opacity);
    this.el.classList.toggle("editing", this.editing);
    for (const id of Object.keys(DEFAULT_LAYOUT) as ControlId[]) {
      const pos = this.layout[id];
      const size = pos.size * s.scale;
      let node: HTMLElement;
      if (id === "ls" || id === "rs") node = this.stick(id, size);
      else if (id === "dpad") node = this.dpad(size);
      else if (id === "touchpad") node = this.touchpad(size);
      else node = this.button(id, size);
      node.style.left = `${pos.x}%`;
      node.style.top = `${pos.y}%`;
      if (pos.hidden) node.classList.add("hidden-ctl");
      node.dataset.ctl = id;
      this.attachEditor(node, id);
      this.nodes.set(id, node);
      this.el.appendChild(node);
    }
  }

  private button(id: ControlId, size: number): HTMLElement {
    const pill = ["l1", "l2", "r1", "r2", "start", "select", "keyboard", "mouse"].includes(id);
    const w = pill && id.startsWith("l") || pill && id.startsWith("r") ? size * 1.3 : size;
    const node = h("div", { class: `tc ${pill ? "btn-pill" : "btn-round"}`, style: { width: `${w}px`, height: `${pill ? size * 0.7 : size}px`, fontSize: `${Math.max(12, size * 0.32)}px` } }, LABELS[id] ?? id);
    node.setAttribute("aria-label", id);
    const bit = BUTTON_BITS[id];
    node.addEventListener("pointerdown", (e) => {
      if (this.editing) return;
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      node.classList.add("pressed");
      if (bit !== undefined) this.setBit(bit, true);
      else if (id === "keyboard") this.cb.onKeyboard();
      else if (id === "mouse") this.cb.onMouseMode();
    });
    const up = () => {
      if (this.editing) return;
      node.classList.remove("pressed");
      if (bit !== undefined) this.setBit(bit, false);
    };
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
    return node;
  }

  private stick(id: "ls" | "rs", size: number): HTMLElement {
    const knob = h("div", { class: "knob" });
    const node = h("div", { class: "tc stick", style: { width: `${size}px`, height: `${size}px` } }, knob);
    const base = id === "ls" ? 0 : 2;
    const clickBit = id === "ls" ? BTN.LS : BTN.RS;
    let start = 0, moved = 0;
    const move = (e: PointerEvent) => {
      const r = node.getBoundingClientRect();
      const rad = r.width / 2;
      let dx = (e.clientX - (r.left + rad)) / rad;
      let dy = (e.clientY - (r.top + rad)) / rad;
      const m = Math.hypot(dx, dy);
      if (m > 1) { dx /= m; dy /= m; }
      moved = Math.max(moved, Math.hypot(dx, dy));
      this.state.a[base] = Math.round(dx * 1000) / 1000;
      this.state.a[base + 1] = Math.round(dy * 1000) / 1000;
      knob.style.transform = `translate(${dx * rad * 0.6}px, ${dy * rad * 0.6}px)`;
      this.emit();
    };
    node.addEventListener("pointerdown", (e) => {
      if (this.editing) return;
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      start = performance.now();
      moved = 0;
      move(e);
    });
    node.addEventListener("pointermove", (e) => { if (!this.editing && node.hasPointerCapture(e.pointerId)) move(e); });
    const end = () => {
      if (this.editing) return;
      this.state.a[base] = 0;
      this.state.a[base + 1] = 0;
      knob.style.transform = "";
      this.emit();
      // A quick tap without moving = stick click (L3/R3).
      if (performance.now() - start < 220 && moved < 0.35) {
        this.setBit(clickBit, true);
        setTimeout(() => this.setBit(clickBit, false), 80);
      }
    };
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
    return node;
  }

  private dpad(size: number): HTMLElement {
    const d = (cls: string, label: string, x: number, y: number) =>
      h("div", { class: `d ${cls}`, style: { left: `${x}%`, top: `${y}%` } }, label);
    const node = h("div", { class: "tc dpad", style: { width: `${size}px`, height: `${size}px` } },
      d("up", "▲", 33.5, 0), d("down", "▼", 33.5, 67), d("left", "◀", 0, 33.5), d("right", "▶", 67, 33.5));
    const dirs = [BTN.UP, BTN.DOWN, BTN.LEFT, BTN.RIGHT];
    const set = (e: PointerEvent | null) => {
      let want = 0;
      if (e) {
        const r = node.getBoundingClientRect();
        const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
        const dead = r.width * 0.12;
        if (dy < -dead && Math.abs(dx) < Math.abs(dy) * 2.4) want |= 1 << BTN.UP;
        if (dy > dead && Math.abs(dx) < Math.abs(dy) * 2.4) want |= 1 << BTN.DOWN;
        if (dx < -dead && Math.abs(dy) < Math.abs(dx) * 2.4) want |= 1 << BTN.LEFT;
        if (dx > dead && Math.abs(dy) < Math.abs(dx) * 2.4) want |= 1 << BTN.RIGHT;
      }
      for (const b of dirs) this.setBit(b, (want & (1 << b)) !== 0);
      node.querySelectorAll(".d").forEach((el, i) => el.classList.toggle("pressed", (want & (1 << dirs[i])) !== 0));
    };
    node.addEventListener("pointerdown", (e) => { if (this.editing) return; e.preventDefault(); node.setPointerCapture(e.pointerId); set(e); });
    node.addEventListener("pointermove", (e) => { if (!this.editing && node.hasPointerCapture(e.pointerId)) set(e); });
    node.addEventListener("pointerup", () => { if (!this.editing) set(null); });
    node.addEventListener("pointercancel", () => { if (!this.editing) set(null); });
    return node;
  }

  private touchpad(size: number): HTMLElement {
    const node = h("div", { class: "tc touchpad", style: { width: `${size * 1.6}px`, height: `${size}px` } }, LABELS.touchpad);
    let last: { x: number; y: number } | null = null, t0 = 0, dist = 0;
    node.addEventListener("pointerdown", (e) => {
      if (this.editing) return;
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      last = { x: e.clientX, y: e.clientY };
      t0 = performance.now();
      dist = 0;
    });
    node.addEventListener("pointermove", (e) => {
      if (this.editing || !last) return;
      const dx = (e.clientX - last.x) * 2, dy = (e.clientY - last.y) * 2;
      dist += Math.abs(dx) + Math.abs(dy);
      last = { x: e.clientX, y: e.clientY };
      if (dx || dy) this.cb.onMouseMove(Math.round(dx), Math.round(dy));
    });
    node.addEventListener("pointerup", () => {
      if (this.editing) return;
      if (performance.now() - t0 < 200 && dist < 12) {
        this.cb.onMouseButton(0, true);
        setTimeout(() => this.cb.onMouseButton(0, false), 40);
      }
      last = null;
    });
    return node;
  }

  // ---------------- layout editor ----------------

  private attachEditor(node: HTMLElement, id: ControlId): void {
    let drag: { px: number; py: number; x: number; y: number } | null = null;
    node.addEventListener("pointerdown", (e) => {
      if (!this.editing) return;
      e.preventDefault();
      e.stopPropagation();
      node.setPointerCapture(e.pointerId);
      drag = { px: e.clientX, py: e.clientY, x: this.layout[id].x, y: this.layout[id].y };
      this.select(id);
    }, true);
    node.addEventListener("pointermove", (e) => {
      if (!this.editing || !drag) return;
      const r = this.el.getBoundingClientRect();
      const x = Math.min(98, Math.max(2, drag.x + ((e.clientX - drag.px) / r.width) * 100));
      const y = Math.min(98, Math.max(2, drag.y + ((e.clientY - drag.py) / r.height) * 100));
      this.layout[id] = { ...this.layout[id], x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
      node.style.left = `${x}%`;
      node.style.top = `${y}%`;
    });
    node.addEventListener("pointerup", () => { drag = null; });
  }

  private select(id: ControlId): void {
    this.selected = id;
    this.nodes.forEach((n, k) => n.style.outlineColor = k === id ? "#fff" : "");
    this.renderBar();
  }

  startEditing(container: HTMLElement): void {
    this.editing = true;
    this.state = { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 };
    this.emit();
    this.render();
    this.bar = h("div", { class: "editor-bar" });
    container.appendChild(this.bar);
    this.renderBar();
  }

  private renderBar(): void {
    if (!this.bar) return;
    const sel = this.selected;
    const items: (HTMLElement | null)[] = [
      h("span", { class: "small muted", style: { alignSelf: "center" } }, sel ? `Selected: ${sel}` : "Drag controls to move them. Tap one to resize or hide it."),
    ];
    if (sel) {
      const pos = this.layout[sel];
      const size = h("input", { type: "range", min: 30, max: 220, value: pos.size, style: { width: "120px" }, oninput: () => {
        this.layout[sel] = { ...this.layout[sel], size: Number(size.value) };
        const keep = this.selected;
        this.render();
        if (keep) this.select(keep);
      } });
      items.push(size, h("button", { class: "btn", onclick: () => {
        this.layout[sel] = { ...pos, hidden: !pos.hidden };
        this.render();
        this.select(sel);
      } }, pos.hidden ? "Show" : "Hide"));
    }
    items.push(
      h("button", { class: "btn", onclick: () => { this.layout = { ...DEFAULT_LAYOUT }; this.selected = null; this.render(); this.renderBar(); } }, "Reset"),
      this.gameKey ? h("button", { class: "btn", onclick: () => this.save(true) }, "Save for this game") : null,
      h("button", { class: "btn primary", onclick: () => this.save(false) }, "Save for all games"),
    );
    this.bar.replaceChildren(...items.filter((x): x is HTMLElement => !!x));
  }

  private save(forGame: boolean): void {
    const key = forGame && this.gameKey ? this.gameKey : "default";
    const layout = structuredClone(this.layout);
    update((s) => {
      s.touch.layouts[key] = layout;
    });
    toast(forGame ? "Layout saved for this game" : "Layout saved");
    this.stopEditing();
  }

  stopEditing(): void {
    this.editing = false;
    this.selected = null;
    this.bar?.remove();
    this.bar = null;
    this.render();
  }

  get isEditing(): boolean { return this.editing; }

  destroy(): void {
    clearInterval(this.resendTimer);
    this.el.remove();
    this.bar?.remove();
  }
}
