//go:build windows

package stream

import (
	"os/exec"
	"syscall"
)

// hideWindow stops ffmpeg from opening a console window.
func hideWindow(c *exec.Cmd) {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
}
