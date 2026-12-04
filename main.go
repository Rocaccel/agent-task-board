// Command task-board serves the Task Board kanban UI over a local HTTP
// server, pushing TODO.md updates through SSE.
//
// Default subcommand is "serve". Run without arguments to start on the
// configured port (default 3000).
package main

import (
	"flag"
	"fmt"
	"os"
	"strings"
)

// Version is set by the build (see Makefile / CI). It falls back to the
// plan-stage value when the build does not override it.
const version = "0.5.2"

func main() {
	serve := flag.NewFlagSet("serve", flag.ContinueOnError)
	port := serve.Int("port", 0, "port to listen on (overrides config and env)")
	baseDir := serve.String("dir", "", "projects base directory (overrides config)")
	headless := serve.Bool("headless", false, "run in headless mode (no console window)")
	lan := serve.Bool("lan", false, "allow access from the local network")
	connect := serve.String("connect", "", "connect to this board address instead of showing the connect screen")
	versionFlag := serve.Bool("version", false, "print version and exit")

	args := os.Args[1:]
	cmd := "serve"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cmd = args[0]
		args = args[1:]
	}
	if err := serve.Parse(args); err != nil {
		if err == flag.ErrHelp {
			return
		}
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}

	switch cmd {
	case "serve":
		if *versionFlag {
			fmt.Println(version)
			return
		}
		if err := run(*port, *baseDir, *headless, *lan, *connect); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "version":
		fmt.Println(version)
	default:
		fmt.Fprintln(os.Stderr, "unknown command:", cmd)
		os.Exit(2)
	}
}
