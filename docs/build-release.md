# Build & Release

## Build Scripts

| Platform | Script | Output |
|----------|--------|--------|
| Windows | `scripts\build-release.ps1` | `release/vX.Y.Z/` and `release/latest/`: `task-board-cli.exe` (console) |
| POSIX | `scripts/build-release.sh` | Same structure; single console binary `task-board` (`task-board-cli.exe` when `GOOS=windows`) |

## What the Build Does

1. Reads version from `main.go` (`const version = "..."`)
2. Creates `release/v{version}/` and `release/latest/`
3. Builds the console server with `-ldflags "-s -w"`
4. Copies to `release/latest/` for scheduler/launch scripts. A running server locks its exe on Windows, so the script stops it, copies, and restarts it headless

Nothing is written to the repository root.

## Launch Scripts

All scripts use `release/latest/task-board-cli.exe`:

| Script | Purpose |
|--------|---------|
| `scripts/start-server.bat` / `.sh` | Start server in background |
| `scripts/restart-server.bat` / `.sh` | Kill existing + start fresh |
| `scripts/register-scheduler.ps1` | Register Windows Scheduled Task: runs `release\latest\task-board-cli.exe` through `conhost.exe --headless` at logon, so no console window appears |

## Version Bump

- Edit `const version` in `main.go`
- Run build script
- Commit + tag: `git tag vX.Y.Z && git push origin vX.Y.Z`

## Web Icons

`scripts\generate-icon.py` regenerates the web icons from `web\favicon.svg`
(requires Python 3 and Pillow: `pip install Pillow`): `internal\server\icon-192.png`
and `icon-512.png` for the web manifest, plus `web\favicon.ico`.

`web\favicon.svg` is the source of truth. `generate-icon.py` supports only
`<rect>` elements with `x`, `y`, `width`, `height`, `rx`, `fill` attributes
and a `viewBox="0 0 32 32"` canvas; edit both files together if the logo
changes.

## Cross-Compilation

```bash
# Windows from Linux/macOS
GOOS=windows GOARCH=amd64 go build -ldflags "-s -w" -o release/latest/task-board-cli.exe .

# Linux from Windows
GOOS=linux GOARCH=amd64 go build -ldflags "-s -w" -o release/latest/task-board .
```

No cgo → pure static binaries work everywhere.