// Package server — process restart (Unix).

//go:build !windows

package server

import (
	"os"
	"os/exec"
	"syscall"
)

// restartCommand builds the detached child process on Unix. It re-runs this
// executable with the same arguments as the current process, exactly like the
// original re-runs node with its own argv.
func restartCommand() *exec.Cmd {
	exe, err := os.Executable()
	if err != nil {
		exe = os.Args[0]
	}
	cmd := exec.Command(exe, os.Args[1:]...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setsid: true,
	}
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.Stdin = nil
	return cmd
}
