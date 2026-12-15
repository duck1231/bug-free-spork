package input

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestToXUSB(t *testing.T) {
	s := GamepadState{Buttons: 1<<BtnA | 1<<BtnUp | 1<<BtnStart | 1<<BtnRT, LX: 1, LY: -1, RX: -1, RY: 0.5, LT: 0.5}
	r := ToXUSB(s)
	if r.Buttons != xA|xDpadUp|xStart {
		t.Fatalf("buttons %04x", r.Buttons)
	}
	if r.ThumbLX != 32767 || r.ThumbLY != 32767 || r.ThumbRX != -32768 || r.ThumbRY != -16384 {
		t.Fatalf("axes %+v", r)
	}
	if r.LeftTrigger != 128 || r.RightTrigger != 255 {
		t.Fatalf("triggers %+v (digital RT should map to full)", r)
	}
}

func TestDispatchValidation(t *testing.T) {
	p := filepath.Join(t.TempDir(), "in.log")
	b, err := NewLogBackend(p)
	if err != nil {
		t.Fatal(err)
	}
	ok := []string{
		`{"t":"g","i":0,"b":1,"a":[0.5,0,0,0],"lt":2}`,
		`{"t":"k","c":"KeyW","d":true}`,
		`{"t":"m","x":99999,"y":-3}`,
		`{"t":"mb","b":2,"d":true}`,
		`{"t":"w","y":120}`,
	}
	for _, s := range ok {
		if err := Dispatch(b, []byte(s)); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
	bad := []string{`{"t":"g","i":9}`, `{"t":"k","c":"PowerOff"}`, `{"t":"mb","b":7}`, `{"t":"zz"}`, `nope`}
	for _, s := range bad {
		if err := Dispatch(b, []byte(s)); err == nil {
			t.Fatalf("%s should fail", s)
		}
	}
	b.Close()
	f, _ := os.Open(p)
	defer f.Close()
	var lines []map[string]any
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var m map[string]any
		_ = json.Unmarshal(sc.Bytes(), &m)
		lines = append(lines, m)
	}
	if len(lines) != 5 {
		t.Fatalf("want 5 lines, got %d", len(lines))
	}
	if lines[0]["xusb"].(map[string]any)["LeftTrigger"].(float64) != 255 {
		t.Fatal("trigger not clamped")
	}
	if lines[2]["dx"].(float64) != 2000 {
		t.Fatal("mouse delta not clamped")
	}
}
