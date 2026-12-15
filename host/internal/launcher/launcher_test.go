package launcher

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"testing"
	"time"

	"github.com/duck1231/bug-free-spork/host/internal/library"
)

func TestLaunchAndClose(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses /bin/sleep")
	}
	dir := t.TempDir()
	exe := filepath.Join(dir, "fakegame")
	src, err := exec.LookPath("sleep")
	if err != nil {
		t.Skip("no sleep binary")
	}
	b, _ := os.ReadFile(src)
	if err := os.WriteFile(exe, b, 0o755); err != nil {
		t.Fatal(err)
	}
	var l Launcher
	g := library.Game{ID: "manual:x", Title: "X", Launch: library.Launch{Exe: exe, Args: []string{"30"}, ProcessDir: dir}}
	if err := l.Launch(g); err != nil {
		t.Fatal(err)
	}
	if l.Current() == nil || l.Current().ID != "manual:x" {
		t.Fatal("current not set")
	}
	pid := l.cmd.Process.Pid
	time.Sleep(100 * time.Millisecond)
	n, err := l.Close()
	if err != nil || n < 1 {
		t.Fatalf("close killed %d err %v", n, err)
	}
	time.Sleep(200 * time.Millisecond)
	if err := exec.Command("kill", "-0", itoa(pid)).Run(); err == nil {
		t.Fatal("process still alive")
	}
	if l.Current() != nil {
		t.Fatal("current should be cleared")
	}
}

func TestIsTooBroad(t *testing.T) {
	for _, d := range []string{"/", "C:\\", "/usr"} {
		if !isTooBroad(d) {
			t.Errorf("%s should be too broad", d)
		}
	}
	if isTooBroad("/home/u/games/Dota") {
		t.Error("game dir flagged")
	}
}

func itoa(i int) string { return strconv.Itoa(i) }

