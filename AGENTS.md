# Agent Task Board — Go

Kanban board server that serves `TODO.md` files over HTTP with live SSE updates. Embedded frontend. Two binaries on Windows:

- `task-board.exe` — windowed app (WebView2, default launch)
- `task-board-cli.exe` — console server (scripts and scheduler)

## Quick Reference

- **Language:** Go 1.24
- **Build:** `powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1` (Windows) / `./scripts/build-release.sh` (POSIX)
- **Test:** `go test ./...` + `python test/api_go.py` (each run builds its own binary) / `powershell -ExecutionPolicy Bypass -File scripts\test.ps1` for all suites
- **Run:** `release\latest\task-board-cli.exe serve --headless` (console, port 3000) or `release\latest\task-board.exe` (window)
- **Config:** `~/.task-board/config.json`
- **Data:** `~/agent-task-board/<project>/TODO.md`

## Commands

| Command | Description |
|---------|-------------|
| `task-board.exe` | Open window with board address choice (default) |
| `task-board.exe --connect URL` | Open window directly on the address |
| `task-board-cli.exe serve` | Start console server (default `serve`) |
| `task-board-cli.exe serve --port N` | Override port |
| `task-board-cli.exe serve --headless` | Run in headless mode (no console window) |
| `task-board-cli.exe serve --lan` | Allow access from the local network |
| `task-board-cli.exe serve --dir DIR` | Override projects directory |
| `task-board-cli.exe version` | Print version |

## Guidelines

For detailed instructions, see:
- [Go Conventions](docs/go.md)
- [Build & Release](docs/build-release.md)
- [Testing](docs/testing.md)
- [Architecture](docs/architecture.md)
- [Git Workflow](docs/git-workflow.md)
- [Configuration](docs/configuration.md)