//go:build !windows

// Package server — open browser on non-Windows platforms.
package server

import (
	"fmt"
	"os/exec"
)

// openBrowser opens the given URL in the default browser.
// On macOS this uses 'open', on Linux this uses 'xdg-open'.
func openBrowser(url string) error {
	var cmd *exec.Cmd
	switch "unix" {
	case "darwin":
		cmd = exec.Command("open", url)
	default: // linux, etc.
		cmd = exec.Command("xdg-open", url)
	}
	return cmd.Start()
}
