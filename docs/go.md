# Go Conventions

Applies to all Go code in this project.

## Version & Toolchain

- **Go version:** 1.24 (see `go.mod`)
- **Module:** `github.com/Rocaccel/agent-task-board-go`
- **Dependencies:** Minimal — only `github.com/fsnotify/fsnotify` for file watching

## Code Style

- Standard library first; avoid external deps unless necessary
- No cgo (enables pure static cross-compilation)
- `gofmt` formatting; no custom style
- Package comments on every file (see `main.go`, `server.go`, `todo.go`)
- Errors as values — wrap with `fmt.Errorf` or custom types (`*HTTPError`)
- Context only in shutdown paths (`App.Shutdown`, windowed exit); request handlers are synchronous

## Project Structure

```
internal/
  config/     # config.json load/save, defaults, env overrides
  server/     # HTTP, SSE, PIN, static files, routing
  todo/       # TODO.md parsing, mutations, board building
```

- `main.go` — entry point, flags, delegates to `server.Serve`
- No global mutable state outside `server` package (protected by mutexes)

## Patterns

| Pattern | Usage |
|---------|-------|
| `*HTTPError` | Domain errors with HTTP status; checked in handlers |
| `sync.Mutex` | All shared state (`pinGate`, `folderState`, `states` map) |
| `atomic` rename | `WriteAtomic` via temp file + `os.Rename` |
| `sha1` rev | Content hash for stale-board detection (SSE/ETag) |
| Embedded assets | `//go:embed` in `embed.go` → served from memory |

## Build Flags

- **Windows GUI (no console):** `-ldflags "-s -w -H=windowsgui"`
- Applied in `scripts/build-release.ps1` and `build-release.sh` (when `GOOS=windows`)
- Version injected via `const version` in `main.go` (read by build script)

## Testing

- `go test ./...` — unit tests in `*_test.go`
- `-race` on Linux/macOS only (Windows requires cgo)
- Integration tests in `test/` (Python + Node) — require built binary