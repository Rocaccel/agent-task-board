// Package main — console entry point. Build without the `desktop` tag.

//go:build !desktop

package main

import (
	"github.com/Rocaccel/agent-task-board-go/internal/server"
)

// run starts the console server. --connect is ignored here: the console
// binary always serves.
func run(port int, baseDir string, headless, lan bool, connect string) error {
	return server.Serve(port, baseDir, headless, lan)
}
