// Package input injects client controller, keyboard and mouse input on the host.
package input

import (
	"encoding/json"
	"fmt"
	"math"
)

// Standard Gamepad (W3C "standard" mapping) button indices.
const (
	BtnA = iota
	BtnB
	BtnX
	BtnY
	BtnLB
	BtnRB
	BtnLT
	BtnRT
	BtnBack
	BtnStart
	BtnLS
	BtnRS
	BtnUp
	BtnDown
	BtnLeft
	BtnRight
	BtnGuide
	BtnTouchpad
)

// MaxPads is the number of virtual controllers a session may use.
const MaxPads = 4

// GamepadState is the full state of one controller. Axes are in [-1,1] with
// +Y pointing down (W3C convention); triggers are in [0,1].
type GamepadState struct {
	Buttons uint32
	LX, LY  float64
	RX, RY  float64
	LT, RT  float64
}

// Pressed reports whether button b is held.
func (s GamepadState) Pressed(b int) bool { return s.Buttons&(1<<uint(b)) != 0 }

// Backend is implemented per OS.
type Backend interface {
	Gamepad(index int, s GamepadState) error
	Key(code string, down bool) error
	MouseMove(dx, dy int) error
	MouseButton(button int, down bool) error
	Wheel(dy int) error
	// SetRumbleHandler registers a callback for force feedback from games (0..1 per motor).
	SetRumbleHandler(func(index int, strong, weak float64))
	Close() error
}

// Event is the wire format sent by clients over the "input" data channel.
//
//	{"t":"g","i":0,"b":4097,"a":[lx,ly,rx,ry],"lt":0,"rt":1}   gamepad state
//	{"t":"k","c":"KeyW","d":true}                             key down/up (KeyboardEvent.code)
//	{"t":"m","x":5,"y":-3}                                    relative mouse move
//	{"t":"mb","b":0,"d":true}                                 mouse button (0 left,1 middle,2 right)
//	{"t":"w","y":-120}                                        wheel
//	{"t":"gx","i":0}                                          controller disconnected
type Event struct {
	T  string    `json:"t"`
	I  int       `json:"i,omitempty"`
	B  uint32    `json:"b,omitempty"`
	A  []float64 `json:"a,omitempty"`
	LT float64   `json:"lt,omitempty"`
	RT float64   `json:"rt,omitempty"`
	C  string    `json:"c,omitempty"`
	D  bool      `json:"d,omitempty"`
	X  int       `json:"x,omitempty"`
	Y  int       `json:"y,omitempty"`
}

func clamp(v, lo, hi float64) float64 {
	if math.IsNaN(v) {
		return 0
	}
	return math.Max(lo, math.Min(hi, v))
}

// Dispatch validates one wire event and forwards it to the backend.
func Dispatch(b Backend, raw []byte) error {
	var e Event
	if err := json.Unmarshal(raw, &e); err != nil {
		return fmt.Errorf("input: bad event: %w", err)
	}
	switch e.T {
	case "g":
		if e.I < 0 || e.I >= MaxPads {
			return fmt.Errorf("input: pad index %d out of range", e.I)
		}
		s := GamepadState{Buttons: e.B & (1<<18 - 1), LT: clamp(e.LT, 0, 1), RT: clamp(e.RT, 0, 1)}
		if len(e.A) >= 4 {
			s.LX, s.LY, s.RX, s.RY = clamp(e.A[0], -1, 1), clamp(e.A[1], -1, 1), clamp(e.A[2], -1, 1), clamp(e.A[3], -1, 1)
		}
		return b.Gamepad(e.I, s)
	case "gx":
		if e.I < 0 || e.I >= MaxPads {
			return nil
		}
		return b.Gamepad(e.I, GamepadState{})
	case "k":
		if _, ok := Keys[e.C]; !ok {
			return fmt.Errorf("input: unsupported key %q", e.C)
		}
		return b.Key(e.C, e.D)
	case "m":
		return b.MouseMove(clampInt(e.X, 2000), clampInt(e.Y, 2000))
	case "mb":
		if e.B > 2 {
			return fmt.Errorf("input: bad mouse button %d", e.B)
		}
		return b.MouseButton(int(e.B), e.D)
	case "w":
		return b.Wheel(clampInt(e.Y, 1200))
	}
	return fmt.Errorf("input: unknown event type %q", e.T)
}

func clampInt(v, lim int) int {
	if v > lim {
		return lim
	}
	if v < -lim {
		return -lim
	}
	return v
}

// XUSB button bits (XInput).
const (
	xDpadUp    = 0x0001
	xDpadDown  = 0x0002
	xDpadLeft  = 0x0004
	xDpadRight = 0x0008
	xStart     = 0x0010
	xBack      = 0x0020
	xLThumb    = 0x0040
	xRThumb    = 0x0080
	xLShoulder = 0x0100
	xRShoulder = 0x0200
	xGuide     = 0x0400
	xA         = 0x1000
	xB         = 0x2000
	xX         = 0x4000
	xY         = 0x8000
)

// XUSBReport mirrors the ViGEm XUSB_REPORT struct.
type XUSBReport struct {
	Buttons      uint16
	LeftTrigger  uint8
	RightTrigger uint8
	ThumbLX      int16
	ThumbLY      int16
	ThumbRX      int16
	ThumbRY      int16
}

// ToXUSB converts a standard-mapping state to an Xbox 360 report.
func ToXUSB(s GamepadState) XUSBReport {
	m := []struct {
		b int
		x uint16
	}{{BtnA, xA}, {BtnB, xB}, {BtnX, xX}, {BtnY, xY}, {BtnLB, xLShoulder}, {BtnRB, xRShoulder},
		{BtnBack, xBack}, {BtnStart, xStart}, {BtnLS, xLThumb}, {BtnRS, xRThumb},
		{BtnUp, xDpadUp}, {BtnDown, xDpadDown}, {BtnLeft, xDpadLeft}, {BtnRight, xDpadRight}, {BtnGuide, xGuide},
		{BtnTouchpad, xBack}}
	var r XUSBReport
	for _, e := range m {
		if s.Pressed(e.b) {
			r.Buttons |= e.x
		}
	}
	lt, rt := s.LT, s.RT
	if s.Pressed(BtnLT) && lt == 0 {
		lt = 1
	}
	if s.Pressed(BtnRT) && rt == 0 {
		rt = 1
	}
	r.LeftTrigger = uint8(math.Round(clamp(lt, 0, 1) * 255))
	r.RightTrigger = uint8(math.Round(clamp(rt, 0, 1) * 255))
	r.ThumbLX = axis(s.LX)
	r.ThumbLY = axis(-s.LY) // XInput: +Y is up
	r.ThumbRX = axis(s.RX)
	r.ThumbRY = axis(-s.RY)
	return r
}

func axis(v float64) int16 {
	v = clamp(v, -1, 1)
	if v >= 0 {
		return int16(math.Round(v * 32767))
	}
	return int16(math.Round(v * 32768))
}
