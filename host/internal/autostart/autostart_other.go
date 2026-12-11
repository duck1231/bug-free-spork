//go:build !windows

package autostart

import "errors"

func enableWindows(string) error { return errors.New("windows only") }
func disableWindows() error      { return errors.New("windows only") }
