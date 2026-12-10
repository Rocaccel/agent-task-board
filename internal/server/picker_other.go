//go:build !windows

package server

import "errors"

func pickFolderWindows() (string, error) {
	return "", errors.New("folder picker: not supported on this platform")
}
