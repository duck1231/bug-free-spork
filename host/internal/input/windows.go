//go:build windows

package input

import (
	"fmt"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Windows backend:
//   - Controllers: virtual Xbox 360 pads through the ViGEmBus driver, driven by
//     ViGEmClient.dll (place it next to gamebridge-host.exe). Without the driver,
//     keyboard and mouse still work and controller input returns an error.
//   - Keyboard/mouse: SendInput with hardware scancodes (works with DirectInput/raw-input games).

var (
	user32        = windows.NewLazySystemDLL("user32.dll")
	procSendInput = user32.NewProc("SendInput")
)

const (
	inputMouse    = 0
	inputKeyboard = 1

	keyeventfExtended = 0x0001
	keyeventfKeyUp    = 0x0002
	keyeventfScancode = 0x0008

	mouseeventfMove       = 0x0001
	mouseeventfLeftDown   = 0x0002
	mouseeventfLeftUp     = 0x0004
	mouseeventfRightDown  = 0x0008
	mouseeventfRightUp    = 0x0010
	mouseeventfMiddleDown = 0x0020
	mouseeventfMiddleUp   = 0x0040
	mouseeventfWheel      = 0x0800
)

// INPUT on amd64 is 40 bytes: type(4) + pad(4) + union(32).
type winInput struct {
	typ  uint32
	_    uint32
	data [32]byte
}

type mouseInput struct {
	dx, dy    int32
	mouseData uint32
	flags     uint32
	time      uint32
	extra     uintptr
}

type kbdInput struct {
	vk, scan uint16
	flags    uint32
	time     uint32
	extra    uintptr
}

func sendInputs(in []winInput) error {
	n, _, err := procSendInput.Call(uintptr(len(in)), uintptr(unsafe.Pointer(&in[0])), unsafe.Sizeof(in[0]))
	if int(n) != len(in) {
		return fmt.Errorf("SendInput: %v (blocked by UIPI? run the host with the same privileges as the game)", err)
	}
	return nil
}

func mouse(m mouseInput) error {
	var in winInput
	in.typ = inputMouse
	*(*mouseInput)(unsafe.Pointer(&in.data[0])) = m
	return sendInputs([]winInput{in})
}

type vigem struct {
	dll                                                       *windows.LazyDLL
	alloc, connect, targetAlloc, targetAdd, update, register *windows.LazyProc
	client                                                    uintptr
	pads                                                      [MaxPads]uintptr
}

type winBackend struct {
	mu       sync.Mutex
	vg       *vigem
	vgErr    error
	rumble   func(int, float64, float64)
	callback uintptr
}

var activeBackend *winBackend

// NewOSBackend creates the Windows backend.
func NewOSBackend() (Backend, error) {
	b := &winBackend{}
	b.vg, b.vgErr = loadViGEm()
	activeBackend = b
	b.callback = syscall.NewCallback(func(client, target uintptr, large, small, led uint8, user uintptr) uintptr {
		ab := activeBackend
		if ab == nil || ab.rumble == nil {
			return 0
		}
		ab.rumble(int(user), float64(large)/255, float64(small)/255)
		return 0
	})
	return b, nil
}

func loadViGEm() (*vigem, error) {
	dll := windows.NewLazyDLL("ViGEmClient.dll")
	if err := dll.Load(); err != nil {
		return nil, fmt.Errorf("ViGEmClient.dll not found next to the host executable: %w", err)
	}
	v := &vigem{dll: dll,
		alloc:       dll.NewProc("vigem_alloc"),
		connect:     dll.NewProc("vigem_connect"),
		targetAlloc: dll.NewProc("vigem_target_x360_alloc"),
		targetAdd:   dll.NewProc("vigem_target_add"),
		update:      dll.NewProc("vigem_target_x360_update"),
		register:    dll.NewProc("vigem_target_x360_register_notification"),
	}
	v.client, _, _ = v.alloc.Call()
	if v.client == 0 {
		return nil, fmt.Errorf("vigem_alloc failed")
	}
	if r, _, _ := v.connect.Call(v.client); r != 0x20000000 { // VIGEM_ERROR_NONE
		return nil, fmt.Errorf("ViGEmBus driver not installed or not running (code 0x%x)", r)
	}
	return v, nil
}

func (b *winBackend) pad(i int) (uintptr, error) {
	if b.vg == nil {
		return 0, b.vgErr
	}
	if t := b.vg.pads[i]; t != 0 {
		return t, nil
	}
	t, _, _ := b.vg.targetAlloc.Call()
	if r, _, _ := b.vg.targetAdd.Call(b.vg.client, t); r != 0x20000000 {
		return 0, fmt.Errorf("vigem_target_add failed (0x%x)", r)
	}
	_, _, _ = b.vg.register.Call(b.vg.client, t, b.callback, uintptr(i))
	b.vg.pads[i] = t
	return t, nil
}

func (b *winBackend) Gamepad(i int, s GamepadState) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	t, err := b.pad(i)
	if err != nil {
		return err
	}
	r := ToXUSB(s)
	// XUSB_REPORT (12 bytes) is passed by value; the Windows x64 ABI passes it by hidden pointer.
	if ret, _, _ := b.vg.update.Call(b.vg.client, t, uintptr(unsafe.Pointer(&r))); ret != 0x20000000 {
		return fmt.Errorf("vigem update failed (0x%x)", ret)
	}
	return nil
}

func (b *winBackend) Key(code string, down bool) error {
	k := Keys[code]
	flags := uint32(keyeventfScancode)
	if k.Extended {
		flags |= keyeventfExtended
	}
	if !down {
		flags |= keyeventfKeyUp
	}
	var in winInput
	in.typ = inputKeyboard
	*(*kbdInput)(unsafe.Pointer(&in.data[0])) = kbdInput{scan: k.Scan, flags: flags}
	return sendInputs([]winInput{in})
}

func (b *winBackend) MouseMove(dx, dy int) error {
	return mouse(mouseInput{dx: int32(dx), dy: int32(dy), flags: mouseeventfMove})
}

func (b *winBackend) MouseButton(btn int, down bool) error {
	f := [3][2]uint32{{mouseeventfLeftDown, mouseeventfLeftUp}, {mouseeventfMiddleDown, mouseeventfMiddleUp}, {mouseeventfRightDown, mouseeventfRightUp}}
	idx := 1
	if down {
		idx = 0
	}
	return mouse(mouseInput{flags: f[btn][idx]})
}

func (b *winBackend) Wheel(dy int) error {
	// Browser deltaY > 0 scrolls down; WHEEL_DELTA > 0 scrolls up.
	return mouse(mouseInput{mouseData: uint32(int32(-dy)), flags: mouseeventfWheel})
}

func (b *winBackend) SetRumbleHandler(f func(int, float64, float64)) {
	b.mu.Lock()
	b.rumble = f
	b.mu.Unlock()
}

func (b *winBackend) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.vg == nil {
		return nil
	}
	remove := b.vg.dll.NewProc("vigem_target_remove")
	free := b.vg.dll.NewProc("vigem_target_free")
	for i, t := range b.vg.pads {
		if t != 0 {
			_, _, _ = remove.Call(b.vg.client, t)
			_, _, _ = free.Call(t)
			b.vg.pads[i] = 0
		}
	}
	return nil
}
