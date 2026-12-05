//go:build !windows

package server

import "errors"

// pickFolderWindows exists only so the platform dispatch in picker.go
// compiles everywhere. Windows uses picker_windows.go.
func pickFolderWindows() (string, error) {
	return "", errors.New("folder picker: not supported on this platform")
}
