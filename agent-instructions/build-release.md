# Build & Release

## Build Scripts

| Platform | Script | Output |
|----------|--------|--------|
| Windows | `scripts\build-release.ps1` | `release/vX.Y.Z/task-board.exe` + `release/latest/task-board.exe` |
| POSIX | `scripts/build-release.sh` | Same structure |

## What the Build Does

1. Reads version from `main.go` (`const version = "..."`)
2. Creates `release/v{version}/` and `release/latest/`
3. Builds binary with `-ldflags "-s -w -H=windowsgui"` (Windows) or `-ldflags "-s -w"` (POSIX)
4. Copies to `release/latest/` for scheduler/launch scripts
5. Also copies to repo root (`task-board.exe`) for local dev

## Launch Scripts

All scripts use `release/latest/task-board.exe`:

| Script | Purpose |
|--------|---------|
| `scripts/start-server.bat` / `.sh` | Start server in background |
| `scripts/restart-server.bat` / `.sh` | Kill existing + start fresh |

## Version Bump

- Edit `const version` in `main.go`
- Run build script
- Commit + tag: `git tag vX.Y.Z && git push origin vX.Y.Z`

## Cross-Compilation

```bash
# Windows from Linux/macOS
GOOS=windows GOARCH=amd64 go build -ldflags "-s -w -H=windowsgui" -o release/latest/task-board.exe .

# Linux from Windows
GOOS=linux GOARCH=amd64 go build -ldflags "-s -w" -o release/latest/task-board .
```

No cgo → pure static binaries work everywhere.