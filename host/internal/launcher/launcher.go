// Package launcher starts and stops games on the host.
package launcher

import (
	"fmt"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/shirou/gopsutil/v4/process"

	"github.com/duck1231/bug-free-spork/host/internal/library"
)

// Launcher tracks the currently running game.
type Launcher struct {
	mu      sync.Mutex
	current *library.Game
	cmd     *exec.Cmd
}

// Current returns the running game, if any.
func (l *Launcher) Current() *library.Game {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.current
}

// Launch starts a game. Launcher URIs (steam://, com.epicgames.launcher://, uplay://)
// are handed to the OS so the official launcher handles authentication and DRM.
func (l *Launcher) Launch(g library.Game) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	var cmd *exec.Cmd
	switch {
	case g.Launch.URI != "":
		cmd = openURI(g.Launch.URI)
	case g.Launch.Exe != "":
		cmd = exec.Command(g.Launch.Exe, g.Launch.Args...)
		cmd.Dir = g.Launch.WorkDir
		if cmd.Dir == "" {
			cmd.Dir = filepath.Dir(g.Launch.Exe)
		}
	default:
		return fmt.Errorf("game %s has no launch method", g.ID)
	}
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("launch %s: %w", g.Title, err)
	}
	go func() { _ = cmd.Wait() }()
	gc := g
	l.current = &gc
	l.cmd = cmd
	return nil
}

// Close terminates the running game: the process we started plus every
// process whose executable lives under the game's install folder (needed for
// games started through a launcher URI, where we don't own the process).
func (l *Launcher) Close() (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.current == nil {
		return 0, nil
	}
	killed := 0
	if l.cmd != nil && l.cmd.Process != nil && l.current.Launch.URI == "" {
		if l.cmd.Process.Kill() == nil {
			killed++
		}
	}
	if dir := l.current.Launch.ProcessDir; dir != "" && !isTooBroad(dir) {
		n, err := KillUnder(dir)
		killed += n
		if err != nil {
			return killed, err
		}
	}
	l.current, l.cmd = nil, nil
	return killed, nil
}

// isTooBroad refuses to mass-kill in drive roots or system folders.
func isTooBroad(dir string) bool {
	clean := filepath.Clean(dir)
	if len(clean) <= 3 || clean == filepath.Dir(clean) {
		return true
	}
	lower := strings.ToLower(clean)
	for _, bad := range []string{`c:\windows`, `c:\program files`, `c:\program files (x86)`, "/usr", "/usr/bin", "/bin"} {
		if lower == bad {
			return true
		}
	}
	return false
}

// KillUnder kills every process whose executable path is inside dir.
func KillUnder(dir string) (int, error) {
	prefix := strings.ToLower(filepath.Clean(dir)) + string(filepath.Separator)
	procs, err := process.Processes()
	if err != nil {
		return 0, err
	}
	n := 0
	for _, p := range procs {
		exe, err := p.Exe()
		if err != nil || exe == "" {
			continue
		}
		if strings.HasPrefix(strings.ToLower(filepath.Clean(exe)), prefix) {
			if p.Kill() == nil {
				n++
			}
		}
	}
	return n, nil
}

func openURI(uri string) *exec.Cmd {
	switch runtime.GOOS {
	case "windows":
		// rundll32 avoids cmd.exe quoting pitfalls with & in URIs.
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", uri)
	case "darwin":
		return exec.Command("open", uri)
	default:
		return exec.Command("xdg-open", uri)
	}
}
