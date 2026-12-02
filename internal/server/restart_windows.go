// Package server — process restart (Windows).

//go:build windows

package server

import (
	"os"
	"os/exec"
	"syscall"
)

// restartCommand builds the detached child process on Windows. It re-runs
// this executable with the same arguments as the current process, exactly
// like the original re-runs node with its own argv: flags the user did not
// pass stay absent, so the child reads the saved settings instead.
func restartCommand() *exec.Cmd {
	exe, err := os.Executable()
	if err != nil {
		exe = os.Args[0]
	}
	cmd := exec.Command(exe, os.Args[1:]...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: 0x00000010, // CREATE_NEW_PROCESS_GROUP
	}
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.Stdin = nil
	return cmd
}
