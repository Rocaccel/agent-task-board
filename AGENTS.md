# Agent Task Board — Go

Kanban board server that serves `TODO.md` files over HTTP with live SSE updates. Single static binary with embedded frontend.

## Quick Reference

- **Language:** Go 1.24
- **Build:** `powershell -ExecutionPolicy Bypass -File scripts\build-release.ps1` (Windows) / `./scripts/build-release.sh` (POSIX)
- **Test:** `go test ./...` + `python test/api_go.py` (requires built binary)
- **Run:** `./release/latest/task-board` (serves on port 3000)
- **Config:** `~/.task-board/config.json`
- **Data:** `~/.agent-task-board/<project>/TODO.md`

## Commands

| Command | Description |
|---------|-------------|
| `task-board` | Start server (default `serve` subcommand) |
| `task-board --port N` | Override port |
| `task-board --base-dir DIR` | Override projects directory |
| `task-board version` | Print version |

## Guidelines

For detailed instructions, see:
- [Go Conventions](agent-instructions/go.md)
- [Build & Release](agent-instructions/build-release.md)
- [Testing](agent-instructions/testing.md)
- [Architecture](agent-instructions/architecture.md)
- [Git Workflow](agent-instructions/git-workflow.md)
- [Configuration](agent-instructions/configuration.md)