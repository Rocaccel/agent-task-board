# Testing

Use --consoleless flag to run tests where it may work

## Unit Tests (Go)

```bash
go test ./...           # All packages
go test -race ./...     # Race detector (Linux/macOS only)
go test -v ./internal/todo  # Verbose single package
```

- Tests live in `*_test.go` beside source
- `internal/todo/todo_test.go` — parsing, mutations, priority, sorting
- `internal/server/projects_test.go` — project resolution, symlink guards
- No external test dependencies

## Integration Tests (Python)

Located in `test/`. Every run builds its own binary into
`%TEMP%\task-board-test\` through `test/server_binary.py`, so the suite always
tests current source. Nothing is written to the repository root.

| Script | Purpose |
|--------|---------|
| `test/api_go.py` | 70 HTTP API checks (board, config, PIN, SSE, projects) |
| `test/test/e2e.py` | End-to-end flows |
| `test/test/lan.py` | LAN access / host header tests |
| `test/test/port.py` | Port binding / restart |
| `test/test/reconnect.py` | SSE reconnect behaviour |
| `test/test/skill.py` | Board script (MCP fallback) |

Run:
```bash
python test/api_go.py
python test/test/e2e.py
```

## Integration Tests (Node)

| Script | Purpose |
|--------|---------|
| `test/test/sse.js <project>` | SSE stream test (server must be running) |
| `test/test/speed.js` | Throughput benchmark (starts own server) |

`speed.js` builds the binary into the same temp folder. `sse.js` needs a
server you start yourself, so it stays outside the release gate.

Run:
```bash
node test/test/sse.js global
node test/test/speed.js
```

## Full Run and Promotion

```bash
powershell -ExecutionPolicy Bypass -File scripts\test.ps1
```

Runs `go test ./...` and every Python suite in order, then copies the built
binary to `release/latest/task-board-cli.exe` **only when all of them pass**. On
any failure `release/latest` is left untouched. If the running server locks
that exe, the script stops it, copies the new binary, and restarts it.

## Pre-Test Checklist

1. No build step: each suite compiles fresh source on demand
2. Run Go tests first, then the integration suites
3. Use `scripts\test.ps1` before shipping a release