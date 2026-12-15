package input

import (
	"encoding/json"
	"os"
	"sync"
	"time"
)

// LogBackend writes every injected event as a JSON line. It is used for
// automated end-to-end tests and for diagnosing input problems; it does not
// control the machine.
type LogBackend struct {
	mu sync.Mutex
	f  *os.File
}

// NewLogBackend appends to path.
func NewLogBackend(path string) (*LogBackend, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	return &LogBackend{f: f}, nil
}

func (l *LogBackend) write(v map[string]any) error {
	v["ts"] = time.Now().UnixMilli()
	b, _ := json.Marshal(v)
	l.mu.Lock()
	defer l.mu.Unlock()
	_, err := l.f.Write(append(b, '\n'))
	return err
}

func (l *LogBackend) Gamepad(i int, s GamepadState) error {
	x := ToXUSB(s)
	return l.write(map[string]any{"type": "gamepad", "index": i, "buttons": s.Buttons, "xusb": x})
}
func (l *LogBackend) Key(c string, d bool) error {
	return l.write(map[string]any{"type": "key", "code": c, "down": d})
}
func (l *LogBackend) MouseMove(dx, dy int) error {
	return l.write(map[string]any{"type": "mouse", "dx": dx, "dy": dy})
}
func (l *LogBackend) MouseButton(b int, d bool) error {
	return l.write(map[string]any{"type": "mousebutton", "button": b, "down": d})
}
func (l *LogBackend) Wheel(dy int) error { return l.write(map[string]any{"type": "wheel", "dy": dy}) }
func (l *LogBackend) SetRumbleHandler(func(int, float64, float64)) {}
func (l *LogBackend) Close() error                                { return l.f.Close() }
