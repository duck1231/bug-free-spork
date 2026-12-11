// Physical controllers through the W3C Gamepad API ("standard" mapping:
// DualSense, DualShock 4, Xbox, Switch Pro, Backbone, GameSir and most
// Bluetooth/USB pads on Android, iOS, Windows, macOS and Linux browsers).

export interface PadState { b: number; a: [number, number, number, number]; lt: number; rt: number }

export const BTN = { A: 0, B: 1, X: 2, Y: 3, LB: 4, RB: 5, LT: 6, RT: 7, BACK: 8, START: 9, LS: 10, RS: 11, UP: 12, DOWN: 13, LEFT: 14, RIGHT: 15, GUIDE: 16, TOUCHPAD: 17 } as const;

export function describePad(g: Gamepad): string {
  const id = g.id.toLowerCase();
  if (/dualsense|0ce6|0df2/.test(id)) return "DualSense";
  if (/dualshock|wireless controller|05c4|09cc|054c/.test(id)) return "DualShock 4";
  if (/xbox|xinput|045e/.test(id)) return "Xbox controller";
  if (/pro controller|057e/.test(id)) return "Switch Pro Controller";
  if (/backbone/.test(id)) return "Backbone";
  if (/gamesir/.test(id)) return "GameSir";
  return g.id.replace(/\(.*?\)/g, "").trim().slice(0, 40) || "Controller";
}

/** Radial dead zone with rescaling so small movements stay precise. */
export function applyDeadzone(x: number, y: number, dz: number): [number, number] {
  const mag = Math.hypot(x, y);
  if (mag < dz) return [0, 0];
  const scaled = Math.min(1, (mag - dz) / (1 - dz));
  return [(x / mag) * scaled, (y / mag) * scaled];
}

export function readPad(g: Gamepad, deadzone: number, swapAB: boolean): PadState {
  let b = 0;
  g.buttons.forEach((btn, i) => { if (i < 18 && (btn.pressed || btn.value > 0.5)) b |= 1 << i; });
  if (swapAB) {
    const a = b & 1, bb = (b >> 1) & 1;
    b = (b & ~3) | (a << 1) | bb;
  }
  const ax = g.axes;
  const [lx, ly] = applyDeadzone(ax[0] ?? 0, ax[1] ?? 0, deadzone);
  const [rx, ry] = applyDeadzone(ax[2] ?? 0, ax[3] ?? 0, deadzone);
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { b, a: [r(lx), r(ly), r(rx), r(ry)], lt: r(g.buttons[6]?.value ?? 0), rt: r(g.buttons[7]?.value ?? 0) };
}

const same = (x: PadState, y: PadState) => x.b === y.b && x.lt === y.lt && x.rt === y.rt && x.a.every((v, i) => v === y.a[i]);

/** Polls connected pads every frame and reports changes (plus a periodic resend, since the input channel is unreliable). */
export class GamepadPoller {
  private raf = 0;
  private last = new Map<number, { s: PadState; t: number }>();
  onChange: (index: number, s: PadState) => void = () => {};
  onConnection: (pads: string[]) => void = () => {};
  deadzone = 0.12;
  swapAB = false;

  start(): void {
    window.addEventListener("gamepadconnected", this.conn);
    window.addEventListener("gamepaddisconnected", this.conn);
    const tick = () => {
      this.poll();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
    this.conn();
  }

  connected(): Gamepad[] {
    return (navigator.getGamepads?.() ?? []).filter((g): g is Gamepad => !!g && g.connected);
  }

  private conn = () => this.onConnection(this.connected().map(describePad));

  private poll(): void {
    const now = performance.now();
    const seen = new Set<number>();
    for (const g of this.connected()) {
      const idx = g.index % 4;
      seen.add(idx);
      const s = readPad(g, this.deadzone, this.swapAB);
      const prev = this.last.get(idx);
      if (!prev || !same(prev.s, s) || now - prev.t > 250) {
        this.last.set(idx, { s, t: now });
        this.onChange(idx, s);
      }
    }
    for (const idx of [...this.last.keys()]) if (!seen.has(idx)) {
      this.last.delete(idx);
      this.onChange(idx, { b: 0, a: [0, 0, 0, 0], lt: 0, rt: 0 });
    }
  }

  rumble(i: number, strong: number, weak: number): void {
    const g = this.connected().find((p) => p.index % 4 === i) as any;
    const act = g?.vibrationActuator;
    if (!act) return;
    if (strong === 0 && weak === 0) act.reset?.();
    else act.playEffect?.("dual-rumble", { duration: 1000, strongMagnitude: strong, weakMagnitude: weak }).catch?.(() => {});
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener("gamepadconnected", this.conn);
    window.removeEventListener("gamepaddisconnected", this.conn);
  }
}
