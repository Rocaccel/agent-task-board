//go:build !windows

package server

import (
	"fmt"
	"os/exec"
)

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
