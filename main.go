// Command task-board serves the Task Board kanban UI over a local HTTP
// server, pushing TODO.md updates through SSE. It is a faithful port of the
// Node.js server.js from agent-task-board 0.29.1.
//
// Default subcommand is "serve". Run without arguments to start on the
// configured port (default 3000).
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/Rocaccel/agent-task-board-go/internal/server"
)

// Version is set by the build (see Makefile / CI). It falls back to the
// plan-stage value when the build does not override it.
const version = "0.1.0"

func main() {
	serve := flag.NewFlagSet("serve", flag.ExitOnError)
	port := serve.Int("port", 0, "port to listen on (overrides config and env)")
	baseDir := serve.String("base-dir", "", "projects base directory (overrides config)")
	versionFlag := serve.Bool("version", false, "print version and exit")

	if len(os.Args) < 2 {
		os.Args = append(os.Args, "serve")
	}
	switch os.Args[1] {
	case "serve":
		_ = serve.Parse(os.Args[2:])
		if *versionFlag {
			fmt.Println(version)
			return
		}
		if err := server.Serve(*port, *baseDir); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "version":
		fmt.Println(version)
	default:
		fmt.Fprintln(os.Stderr, "unknown command:", os.Args[1])
		os.Exit(2)
	}
}
