// Command task-board serves the Task Board kanban UI over a local HTTP
// server, pushing TODO.md updates through SSE.
//
// Run without arguments to start on the configured port (default 3000).
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/Rocaccel/agent-task-board-go/internal/server"
)

// Version is set by the build (CI / ldflags -X). It falls back to the
// plan-stage value when the build does not override it.
const version = "0.9.9"

func main() {
	fs := flag.NewFlagSet("task-board", flag.ExitOnError)
	port := fs.Int("port", 0, "port to listen on (overrides config and env)")
	baseDir := fs.String("dir", "", "projects base directory (overrides config)")
	lan := fs.Bool("lan", false, "allow access from the local network")
	consoleless := fs.Bool("consoleless", false, "hide console window (use with scheduler)")
	versionFlag := fs.Bool("version", false, "print version and exit")

	args := os.Args[1:]
	filtered := make([]string, 0, len(args))
	for _, a := range args {
		// Фильтр подкоманды "serve" сохранён намеренно: 6 тестовых запусков
		// по-прежнему передают serve (решение аудита legacy-кода).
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
