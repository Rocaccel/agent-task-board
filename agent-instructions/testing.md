# Testing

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

Located in `test/`. Require built binary at repo root (`task-board.exe`).

| Script | Purpose |
|--------|---------|
| `test/api_go.py` | 69 HTTP API checks (board, config, PIN, SSE, projects) |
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

Run:
```bash
node test/test/sse.js global
node test/test/speed.js
```

## Pre-Test Checklist

1. Build binary: `scripts\build-release.ps1` (or `.sh`)
2. Verify `task-board.exe` exists in repo root
3. Run Go tests first
4. Run integration suites