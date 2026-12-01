// Package autostart registers the host to start when the user logs in.
package autostart

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const name = "GameBridgeHost"

// Enable registers exe (with "run") to start at login.
func Enable(exe string) error {
	switch runtime.GOOS {
	case "windows":
		return enableWindows(exe)
	case "linux":
		dir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		p := filepath.Join(dir, "autostart", "gamebridge-host.desktop")
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		content := fmt.Sprintf("[Desktop Entry]\nType=Application\nName=GameBridge Host\nExec=%q run\nX-GNOME-Autostart-enabled=true\n", exe)
		return os.WriteFile(p, []byte(content), 0o644)
	}
	return fmt.Errorf("autostart not supported on %s", runtime.GOOS)
}

// Disable removes the login item.
func Disable() error {
	switch runtime.GOOS {
	case "windows":
		return disableWindows()
	case "linux":
		dir, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		err = os.Remove(filepath.Join(dir, "autostart", "gamebridge-host.desktop"))
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	return fmt.Errorf("autostart not supported on %s", runtime.GOOS)
}

func quoteWin(exe string) string {
	return `"` + strings.ReplaceAll(exe, `"`, ``) + `" run`
}
