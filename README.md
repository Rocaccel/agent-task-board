<div align="center">
    <img src="web/favicon.svg" width="88" alt="Agent Task Board logo"></img>

# Agent Task Board

The board shows tasks from a plain `TODO.md` file in the browser. Tasks live in files. The board updates without a page reload.
[![Go 1.24](https://img.shields.io/badge/Go-1.24-00ADD8?logo=go&logoColor=white)](https://go.dev)
[![License](https://img.shields.io/badge/license-0BSD-blue?style=flat-square)](LICENSE)

**English** • [Русский](README.ru.md)

[Build](#build) • [Run](#run) • [Flags](#flags) • [Start scripts](#start-scripts) • [Behavior](#behavior) • [Platforms](#platforms) • [Tests](#tests)

![Agent Task Board](images/board.png)

</div>

## Build

```powershell
# Console server (for start scripts and the scheduler)
go build -ldflags "-s -w" -o task-board-cli.exe .
```

A manual build puts the binary in the repository root.

The `scripts\build-release.ps1` script builds the binary.
It puts the file into `release\vX.Y.Z/`.
It copies the file into `release\latest/`.

## Run

```powershell
release\latest\task-board-cli.exe
```

Open `http://localhost:3000/` in a browser.

## Flags

| Flag | Meaning |
|---|---|
| `--port N` | Port (overrides config and env) |
| `--dir DIR` | Base project folder (overrides config) |
| `--lan` | Allow access from the local network |
| `--consoleless` | Hide the console window and suppress browser opening (used by the scheduler and start scripts) |
| `--version` | Print the version |

The server reads these environment variables: `PORT`, `TODO_BASE_DIR`, `MAX_SSE_CLIENTS`, `TB_RESTART_WAIT`.

## Start scripts

Windows: `scripts\start-server.bat`, `scripts\restart-server.bat`

POSIX: `scripts/start-server.sh`, `scripts/restart-server.sh`

## Behavior

- The server keeps data in `TODO.md` files inside project folders under `~/agent-task-board/` (or under `TODO_BASE_DIR`).
- On start the server creates the `global` project by itself.
- The board receives updates over SSE from `/events?project=...`.
- The server stores settings in `~/.task-board/config.json`.
- Non-local clients must enter a 4-digit PIN.
- The server sets a cookie with the PIN that lasts 30 days.

## Platforms

The program runs on Windows, Linux and macOS.
Builds work without cgo: `GOOS=windows go build` and so on.

## Tests

- `go test ./...` checks the domain and server helpers.
- `python test/api_go.py` checks the HTTP API (70 checks).
- `python test/test/lan.py`, `port.py`, `e2e.py`, `reconnect.py`, `skill.py` check their own scenarios.
- `node test/test/sse.js <project>` checks SSE. The server must already be running.
- `node test/test/speed.js` checks speed. The script starts the server itself.
- `powershell -ExecutionPolicy Bypass -File scripts\test.ps1` runs every suite at once.
- `scripts\test.ps1` refreshes `release\latest\` only after all suites pass.

Each suite builds its own binary in the temporary folder `%TEMP%\task-board-test\`.  
The suites never write a binary into the repository root.
