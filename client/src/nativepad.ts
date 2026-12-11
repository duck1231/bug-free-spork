// Controllers in the Android app. The shell reads controller input natively
// (Android KeyEvent/MotionEvent) and pushes it here, because the WebView's own
// Gamepad API isn't reliable when the page comes from a LAN address over http.
// We present those pads through navigator.getGamepads(), so the rest of the UI
// (menus, streaming, rumble) works unchanged.

interface Shell { rumble?(index: number, strong: number, weak: number, ms: number): void }

class NativePad {
  readonly mapping = "standard";
  readonly connected = true;
  timestamp = performance.now();
  buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
  axes = [0, 0, 0, 0];
  readonly vibrationActuator: any;
  constructor(readonly index: number, readonly id: string, shell: Shell) {
    this.vibrationActuator = {
      type: "dual-rumble",
      playEffect: (_t: string, p: { duration?: number; strongMagnitude?: number; weakMagnitude?: number }) => {
        shell.rumble?.(index, p.strongMagnitude ?? 0, p.weakMagnitude ?? 0, p.duration ?? 200);
        return Promise.resolve("complete");
      },
      reset: () => { shell.rumble?.(index, 0, 0, 0); return Promise.resolve("complete"); },
    };
  }
}

export function installNativePads(): void {
  const shell = (globalThis as any).GBAndroid as Shell | undefined;
  if (!shell) return;
  const pads: (NativePad | null)[] = [null, null, null, null];
  (navigator as any).getGamepads = () => pads.slice();
  const fire = (type: string, pad: NativePad) => {
    const ev = new Event(type) as any;
    ev.gamepad = pad;
    window.dispatchEvent(ev);
  };
  // Called by the shell: buttons is a bitmask in standard-mapping order, axes = [lx, ly, rx, ry], triggers 0..1.
  (window as any).__gbPad = (i: number, id: string, buttons: number, axes: number[], lt: number, rt: number) => {
    if (i < 0 || i > 3) return;
    let p = pads[i];
    if (!p) { p = pads[i] = new NativePad(i, id, shell); fire("gamepadconnected", p); }
    p.buttons.forEach((b, k) => {
      const v = k === 6 ? Math.max(lt, (buttons >> 6) & 1) : k === 7 ? Math.max(rt, (buttons >> 7) & 1) : (buttons >> k) & 1;
      b.value = v; b.pressed = v > 0.5 || (k !== 6 && k !== 7 && v > 0); b.touched = b.pressed;
    });
    p.axes = axes.slice(0, 4);
    p.timestamp = performance.now();
  };
  (window as any).__gbPadGone = (i: number) => {
    const p = pads[i];
    if (p) { pads[i] = null; fire("gamepaddisconnected", p); }
  };
}
