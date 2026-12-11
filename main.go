package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/Rocaccel/agent-task-board-go/internal/server"
)

const version = "0.11.10"

func main() {
	fs := flag.NewFlagSet("task-board", flag.ExitOnError)
	port := fs.Int("port", 0, "port to listen on (overrides config and env)")
	baseDir := fs.String("dir", "", "projects base directory (overrides config)")
	lan := fs.Bool("lan", false, "allow access from the local network")
	consoleless := fs.Bool("consoleless", false, "hide console window and suppress browser opening (use with launch scripts)")
	versionFlag := fs.Bool("version", false, "print version and exit")

	args := os.Args[1:]
	filtered := make([]string, 0, len(args))
	for _, a := range args {
		if a == "serve" {
			continue // устаревшая подкоманда, ничего не меняет
		}
		filtered = append(filtered, a)
	}
	_ = fs.Parse(filtered)

	if *versionFlag {
		fmt.Println(version)
		return
	}
	if err := server.Serve(*port, *baseDir, *lan, *consoleless, version); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
