# Build & Release

## Build Scripts

| Platform | Script | Output |
|----------|--------|--------|
| Windows | `scripts\build-release.ps1` | `release/vX.Y.Z/` and `release/latest/`: `task-board.exe` (windowed, `-tags desktop`) + `task-board-cli.exe` (console) |
| POSIX | `scripts/build-release.sh` | Same structure; single console binary `task-board`, or both binaries with `-tags desktop` when `GOOS=windows` |

## What the Build Does

1. Reads version from `main.go` (`const version = "..."`)
2. Creates `release/v{version}/` and `release/latest/`
3. Builds binaries: windowed `task-board.exe` with `-tags desktop -ldflags "-H=windowsgui -s -w"` and console `task-board-cli.exe` with `-ldflags "-s -w"` (Windows); a single console binary on POSIX
4. Copies to `release/latest/` for scheduler/launch scripts. A running server locks its exe on Windows, so the script stops it, copies, and restarts it headless; a locked windowed app is skipped with a warning (the new binary stays in the version folder)

Nothing is written to the repository root.

## Launch Scripts

All scripts use `release/latest/task-board-cli.exe`:

| Script | Purpose |
|--------|---------|
| `scripts/start-server.bat` / `.sh` | Start server in background |
| `scripts/restart-server.bat` / `.sh` | Kill existing + start fresh |
| `scripts/register-scheduler.ps1` | Register Windows Scheduled Task: runs `release\latest\task-board-cli.exe` at logon (console, no window) |

## Version Bump

- Edit `const version` in `main.go`
- Run build script
- Commit + tag: `git tag vX.Y.Z && git push origin vX.Y.Z`

## Application Icon (Windows only)

The windowed binary `task-board.exe` gets an application icon (shown in the
window title, taskbar, and File Explorer) generated at build time:

1. `scripts\generate-icon.py` draws `web\favicon.ico` from `web\favicon.svg`
   (requires Python 3 and Pillow: `pip install Pillow`). The same script also
   regenerates the web-manifest PNG icons `internal\server\icon-192.png` and
   `icon-512.png` from the same SVG.
2. `scripts\build-release.ps1` runs the generator, then embeds the icon into
   `task-board.exe` with `rsrc`
   (`go install github.com/akavel/rsrc@latest`). The temporary
   `rsrc_windows_amd64.syso` is removed after the build, so the repository
   root stays clean and the console binary `task-board-cli.exe` is built
   without an icon.

`web\favicon.svg` is the source of truth. `generate-icon.py` supports only
`<rect>` elements with `x`, `y`, `width`, `height`, `rx`, `fill` attributes
and a `viewBox="0 0 32 32"` canvas; edit both files together if the logo
changes.

## Cross-Compilation

```bash
# Windows from Linux/macOS
GOOS=windows GOARCH=amd64 go build -tags desktop -ldflags "-s -w -H=windowsgui" -o release/latest/task-board.exe .

# Linux from Windows
GOOS=linux GOARCH=amd64 go build -ldflags "-s -w" -o release/latest/task-board .
```

No cgo → pure static binaries work everywhere.