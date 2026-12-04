// Package server — process restart (Windows).

//go:build windows

package server

import (
	"os"
	"os/exec"
	"syscall"
)

// restartCommand builds the detached child process on Windows. It re-runs
// this executable with the same arguments as the current process, dropping a
// stale --connect flag and appending any extra arguments (for example the
// address the window just chose).
func restartCommand(extra []string) *exec.Cmd {
	exe, err := os.Executable()
	if err != nil {
		exe = os.Args[0]
	}
	cmd := exec.Command(exe, restartArgs(os.Args[1:], extra)...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: 0x00000010, // CREATE_NEW_PROCESS_GROUP
	}
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.Stdin = nil
	return cmd
}
