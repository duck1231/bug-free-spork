//go:build !windows && !linux

package input

import "errors"

// NewOSBackend is not implemented on this OS yet.
func NewOSBackend() (Backend, error) {
	return nil, errors.New("input injection is not implemented on this OS; use \"input\": \"log\"")
}
