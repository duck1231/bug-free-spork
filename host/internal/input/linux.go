//go:build linux

package input

import (
	"encoding/binary"
	"fmt"
	"os"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
)

// Linux backend: virtual devices through /dev/uinput (requires write access,
// e.g. a udev rule: KERNEL=="uinput", GROUP="input", MODE="0660").

const (
	uiSetEvBit  = 0x40045564
	uiSetKeyBit = 0x40045565
	uiSetRelBit = 0x40045566
	uiSetAbsBit = 0x40045567
	uiDevCreate = 0x5501
	uiDevDestroy = 0x5502

	evSyn = 0
	evKey = 1
	evRel = 2
	evAbs = 3

	absX, absY, absZ, absRX, absRY, absRZ = 0, 1, 2, 3, 4, 5
	absHat0X, absHat0Y                    = 0x10, 0x11
)

type uinputDev struct{ f *os.File }

func ioctl(fd uintptr, req, val uintptr) error {
	if _, _, e := unix.Syscall(unix.SYS_IOCTL, fd, req, val); e != 0 {
		return e
	}
	return nil
}

type absRange struct{ code, min, max, flat int32 }

func newUinput(name string, vendor, product uint16, keys []uint16, rels []uint16, abs []absRange) (*uinputDev, error) {
	f, err := os.OpenFile("/dev/uinput", os.O_WRONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, fmt.Errorf("open /dev/uinput: %w", err)
	}
	fd := f.Fd()
	set := func(req uintptr, v uint16) {
		if err == nil {
			err = ioctl(fd, req, uintptr(v))
		}
	}
	if len(keys) > 0 {
		set(uiSetEvBit, evKey)
		for _, k := range keys {
			set(uiSetKeyBit, k)
		}
	}
	if len(rels) > 0 {
		set(uiSetEvBit, evRel)
		for _, r := range rels {
			set(uiSetRelBit, r)
		}
	}
	// struct uinput_user_dev
	buf := make([]byte, 80+8+4+4*64*4)
	copy(buf, name)
	binary.LittleEndian.PutUint16(buf[80:], 0x03) // BUS_USB
	binary.LittleEndian.PutUint16(buf[82:], vendor)
	binary.LittleEndian.PutUint16(buf[84:], product)
	binary.LittleEndian.PutUint16(buf[86:], 1)
	if len(abs) > 0 {
		set(uiSetEvBit, evAbs)
		for _, a := range abs {
			set(uiSetAbsBit, uint16(a.code))
			binary.LittleEndian.PutUint32(buf[92+4*a.code:], uint32(a.max))
			binary.LittleEndian.PutUint32(buf[92+256+4*a.code:], uint32(a.min))
			binary.LittleEndian.PutUint32(buf[92+768+4*a.code:], uint32(a.flat))
		}
	}
	if err == nil {
		_, err = f.Write(buf)
	}
	if err == nil {
		err = ioctl(fd, uiDevCreate, 0)
	}
	if err != nil {
		f.Close()
		return nil, fmt.Errorf("uinput setup: %w", err)
	}
	return &uinputDev{f: f}, nil
}

func (d *uinputDev) emit(events ...[3]int32) error {
	buf := make([]byte, 0, 24*(len(events)+1))
	now := time.Now()
	ev := func(t, c, v int32) {
		var e [24]byte
		binary.LittleEndian.PutUint64(e[0:], uint64(now.Unix()))
		binary.LittleEndian.PutUint64(e[8:], uint64(now.Nanosecond()/1000))
		binary.LittleEndian.PutUint16(e[16:], uint16(t))
		binary.LittleEndian.PutUint16(e[18:], uint16(c))
		binary.LittleEndian.PutUint32(e[20:], uint32(v))
		buf = append(buf, e[:]...)
	}
	for _, e := range events {
		ev(e[0], e[1], e[2])
	}
	ev(evSyn, 0, 0)
	_, err := d.f.Write(buf)
	return err
}

func (d *uinputDev) close() {
	_ = ioctl(d.f.Fd(), uiDevDestroy, 0)
	d.f.Close()
}

var padButtons = []struct {
	b    int
	code int32
}{{BtnA, 0x130}, {BtnB, 0x131}, {BtnX, 0x133}, {BtnY, 0x134}, {BtnLB, 0x136}, {BtnRB, 0x137},
	{BtnBack, 0x13a}, {BtnStart, 0x13b}, {BtnGuide, 0x13c}, {BtnLS, 0x13d}, {BtnRS, 0x13e}}

type linuxBackend struct {
	mu   sync.Mutex
	pads [MaxPads]*uinputDev
	kbm  *uinputDev
	kerr error
}

// NewOSBackend creates the uinput backend.
func NewOSBackend() (Backend, error) {
	b := &linuxBackend{}
	keys := []uint16{0x110, 0x111, 0x112} // BTN_LEFT/RIGHT/MIDDLE
	for _, k := range Keys {
		keys = append(keys, k.Linux)
	}
	b.kbm, b.kerr = newUinput("GameBridge Keyboard/Mouse", 0x1209, 0x6762, keys, []uint16{0, 1, 8}, nil)
	if b.kerr != nil {
		return nil, b.kerr
	}
	return b, nil
}

func (b *linuxBackend) Gamepad(i int, s GamepadState) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.pads[i] == nil {
		var keys []uint16
		for _, p := range padButtons {
			keys = append(keys, uint16(p.code))
		}
		st := int32(32767)
		d, err := newUinput(fmt.Sprintf("GameBridge Pad %d", i+1), 0x045e, 0x028e, keys, nil, []absRange{
			{absX, -32768, st, 128}, {absY, -32768, st, 128}, {absRX, -32768, st, 128}, {absRY, -32768, st, 128},
			{absZ, 0, 255, 0}, {absRZ, 0, 255, 0}, {absHat0X, -1, 1, 0}, {absHat0Y, -1, 1, 0}})
		if err != nil {
			return err
		}
		b.pads[i] = d
	}
	x := ToXUSB(s)
	ev := make([][3]int32, 0, 20)
	for _, p := range padButtons {
		v := int32(0)
		if s.Pressed(p.b) {
			v = 1
		}
		ev = append(ev, [3]int32{evKey, p.code, v})
	}
	hat := func(neg, pos int) int32 {
		switch {
		case s.Pressed(neg):
			return -1
		case s.Pressed(pos):
			return 1
		}
		return 0
	}
	ev = append(ev,
		[3]int32{evAbs, absX, int32(x.ThumbLX)}, [3]int32{evAbs, absY, int32(-x.ThumbLY)},
		[3]int32{evAbs, absRX, int32(x.ThumbRX)}, [3]int32{evAbs, absRY, int32(-x.ThumbRY)},
		[3]int32{evAbs, absZ, int32(x.LeftTrigger)}, [3]int32{evAbs, absRZ, int32(x.RightTrigger)},
		[3]int32{evAbs, absHat0X, hat(BtnLeft, BtnRight)}, [3]int32{evAbs, absHat0Y, hat(BtnUp, BtnDown)})
	return b.pads[i].emit(ev...)
}

func boolInt(v bool) int32 {
	if v {
		return 1
	}
	return 0
}

func (b *linuxBackend) Key(code string, down bool) error {
	return b.kbm.emit([3]int32{evKey, int32(Keys[code].Linux), boolInt(down)})
}

func (b *linuxBackend) MouseMove(dx, dy int) error {
	return b.kbm.emit([3]int32{evRel, 0, int32(dx)}, [3]int32{evRel, 1, int32(dy)})
}

func (b *linuxBackend) MouseButton(btn int, down bool) error {
	codes := [3]int32{0x110, 0x112, 0x111}
	return b.kbm.emit([3]int32{evKey, codes[btn], boolInt(down)})
}

func (b *linuxBackend) Wheel(dy int) error {
	clicks := -dy / 100
	if clicks == 0 && dy != 0 {
		clicks = -dy / abs(dy)
	}
	return b.kbm.emit([3]int32{evRel, 8, int32(clicks)})
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func (b *linuxBackend) SetRumbleHandler(func(int, float64, float64)) {}

func (b *linuxBackend) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	for i, p := range b.pads {
		if p != nil {
			p.close()
			b.pads[i] = nil
		}
	}
	if b.kbm != nil {
		b.kbm.close()
	}
	return nil
}

var _ = unsafe.Sizeof(0)
