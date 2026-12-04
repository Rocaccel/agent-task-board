# Agent Task Board — Go

Kanban board server that serves `TODO.md` files over HTTP with live SSE updates. Single static binary with embedded frontend.

## Quick Reference

- **Language:** Go 1.24
- **Build:** `powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1` (Windows) / `./scripts/build-release.sh` (POSIX)
- **Test:** `go test ./...` + `python test/api_go.py` (each run builds its own binary) / `powershell -ExecutionPolicy Bypass -File scripts\test.ps1` for all suites
- **Run:** `./release/latest/task-board` (serves on port 3000)
- **Config:** `~/.task-board/config.json`
- **Data:** `~/agent-task-board/<project>/TODO.md`

## Commands

| Command | Description |
|---------|-------------|
| `task-board` | Start server (default `serve` subcommand) |
| `task-board --port N` | Override port |
| `task-board --headless` | Run in headless mode (no console window) |
| `task-board --lan` | Allow access from the local network |
| `task-board --dir DIR` | Override projects directory |
| `task-board version` | Print version |

## Guidelines

For detailed instructions, see:
- [Go Conventions](docs/go.md)
- [Build & Release](docs/build-release.md)
- [Testing](docs/testing.md)
- [Architecture](docs/architecture.md)
- [Git Workflow](docs/git-workflow.md)
- [Configuration](docs/configuration.md)