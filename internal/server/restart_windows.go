// Package server — process restart (Windows).

//go:build windows

package server

import (
	"os"
	"os/exec"
	"syscall"
)

// restartCommand builds the detached child process on Windows.
func restartCommand(s *startup) *exec.Cmd {
	exe, err := os.Executable()
	if err != nil {
		exe = os.Args[0]
	}
	args := []string{"serve"}
	if s.port > 0 {
		args = append(args, "-port", itoa(s.port))
	}
	if s.baseDir != "" {
		args = append(args, "-base-dir", s.baseDir)
	}
	cmd := exec.Command(exe, args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: 0x00000010, // CREATE_NEW_PROCESS_GROUP
	}
	cmd.Stdout = nil
	cmd.Stderr = nil
	cmd.Stdin = nil
	return cmd
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n % 10)}, b...)
		n /= 10
	}
	return string(b)
}
