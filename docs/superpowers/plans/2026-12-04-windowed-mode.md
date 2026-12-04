# Windowed Mode — Implementation Plan

**Spec:** [2026-12-04-windowed-mode-design.md](../specs/2026-12-04-windowed-mode-design.md)
**Version:** 0.4.5 → 0.5.0

## Acceptance criteria

1. `task-board.exe` opens a window with the connect screen.
2. `This computer` attaches to a running board or starts one.
3. `Remote address` connects to a board on another PC, including the PIN page.
4. Closing a window that owns the server stops the server. Closing a window
   attached to a remote server leaves that server running.
5. `task-board-cli.exe` behaves like today's binary.
6. `scripts/test.ps1` passes.
7. `go build -tags desktop` produces a windowed binary without cgo.

## Preconditions

- Working tree is clean except `scripts/test.ps1` and `test/server_binary.py`,
  which are untracked user work. Do not touch them.
- Baseline: `go test ./...` and `python test/api_go.py` pass before step 1.

## Steps

### Step 1 — Split server construction from serving

**Why:** the window must start the server and learn its address before opening.

**Files:** `internal/server/server.go`, `internal/server/router.go`,
`internal/server/lifecycle_test.go` (new).

**Work:**

1. Add `server.Options{Port, BaseDir, Lan}` and `server.App`.
2. Move the startup resolution and mux building from `Serve` into `New`.
3. Add `Start() (addr string, error)`. Bind with `net.Listen` synchronously,
   then serve in a goroutine. Move the `EADDRINUSE` retry loop here.
4. Add `Wait() error`, `Shutdown(ctx) error`, `URL() string`.
5. Add `ResolvePort(cliPort int) int` with `cliPort > PORT > config > 3000`.
6. Keep `Serve(port, dir, headless, lan)` as `New` + `Start` + `Wait`.
7. Do not change any HTTP behavior.

**Tests:** `TestAppStartShutdown` — start on a free port, `GET /api/state`
returns 200, `Shutdown` returns, the port accepts a new listener.
`TestResolvePort` — flag beats env beats config.

**Verify:** `go test ./...`, `python test/api_go.py`.

**Commit:** `refactor(server): разделить сборку и запуск сервера`, version 0.4.5.

### Step 2 — State marker, log file, restart arguments

**Files:** `internal/server/router.go`, `internal/server/server.go`,
`internal/server/restart_windows.go`, `internal/server/restart_unix.go`,
`internal/server/state_test.go` (new), `test/api_go.py`.

**Work:**

1. `/api/state` returns `"app": "task-board"`.
2. Add `SetLogFile(path string)`. `logError` appends a timestamped line and
   rotates at 1 MiB to `<path>.1`.
3. Add `SetRestartArgs(args ...string)`.
4. Add `restartArgs(current []string, extra []string) []string`. It drops an
   existing `--connect` pair and appends `extra`. Both `restart_*` files use it.
5. `test/api_go.py`: assert the `app` marker.

**Tests:** marker test, `restartArgs` table test, log rotation test.

**Verify:** `go test ./...`, `python test/api_go.py`.

**Commit:** `feat(server): маркер состояния, лог-файл и аргументы перезапуска`,
version 0.4.6.

### Step 3 — Desktop helpers without the window

**Files:** `internal/desktop/probe.go`, `state.go`, `probe_test.go` (new).

**Work:**

1. `NormalizeAddress(raw string) (string, error)` per the spec.
2. `ProbeLocalURL(url string, timeout) (bool, error)` — 200 JSON with the `app`
   marker.
3. `ProbeRemote(url string, timeout) (bool, error)` — any HTTP response counts.
4. `LoadWindowState()` / `SaveWindowState()` for `~/.task-board/window.json`.
   A broken file is an empty state.
5. No build tags: this code is platform-neutral and testable everywhere.

**Tests:** `NormalizeAddress` table (six cases from the spec plus IPv6 and
empty input), probes against `httptest`, state round-trip and broken file.

**Verify:** `go test ./internal/desktop/...`.

**Commit:** `feat(desktop): проверка адреса и состояние окна`, version 0.4.7.

### Step 4 — Windows window and connect screen

**Files:** `go.mod`, `go.sum`, `internal/desktop/desktop.go`,
`open_windows.go`, `open_stub.go`, `msgbox_windows.go`, `connect.go`,
`connect.html`, `connect_test.go` (new).

**Work:**

1. `go get github.com/jchv/go-webview2`.
2. `Window` interface: `Run`, `Close`, `Navigate`, `Bind`.
3. `Open(opts)` in `open_windows.go`: WebView2 with `DataPath` under
   `%LOCALAPPDATA%\agent-task-board\webview2`, 1280×860, centered, title.
   Map a `nil` webview to `ErrNoRuntime`.
4. `open_stub.go` returns `ErrUnsupported`.
5. `connect.html`: centered card, local button, address field, Connect button,
   inline error, spinner state. No external assets.
6. `connect.go`: render placeholders, register `connectLocal` and
   `connectRemote`, navigate on success.
7. `msgbox_windows.go`: `MessageBoxW` helper.

**Tests:** `renderConnect` fills placeholders and escapes the address.

**Verify:** `go build -tags desktop .` on Windows (expected to fail on missing
`main` wiring until step 5 — build the package instead:
`go build -tags desktop ./internal/desktop/`).

**Commit:** `feat(desktop): окно WebView2 и экран выбора адреса`,
version 0.4.8.

### Step 5 — Wire the two entry modes

**Files:** `main.go`, `mode_desktop.go` (new), `mode_console.go` (new).

**Work:**

1. `main.go`: parse `--port`, `--dir`, `--headless`, `--lan`, `--connect`,
   `--version`, dispatch to `runConsole` or `runWindowed` by build tag.
2. `runConsole`: current behavior. `--connect` is ignored.
3. `runWindowed`:
   - `runtime.LockOSThread()`.
   - `server.SetLogFile(~/.task-board/task-board.log)`.
   - `--headless` → message box and exit 1.
   - Resolve the port, probe locally, render the connect screen, open the window.
   - `connectLocal` / `connectRemote` per the spec.
   - After a successful owned connection: `server.SetRestartArgs("--connect", url)`.
   - `Run()` returns → `Shutdown` with a 3 s deadline → `os.Exit(0)`.
   - `ErrNoRuntime` → message box, exit 1.
4. Bump `const version` to 0.5.0 and cut the CHANGELOG section.

**Verify:** build both binaries, run the manual checklist items 1–7.

**Commit:** `feat: оконный режим по умолчанию`, version 0.5.0, tag.

### Step 6 — Build and launch scripts

**Files:** `scripts/build-release.ps1`, `scripts/start-server.bat`,
`scripts/restart-server.bat`, `docs/build-release.md`.

**Work:**

1. Build `task-board.exe` with `-tags desktop -ldflags "-H=windowsgui -s -w"`.
2. Build `task-board-cli.exe` with `-ldflags "-s -w"`.
3. Copy both into `release/latest/`.
4. Point both `.bat` scripts at `task-board-cli.exe`.
5. Document the scheduled task target.

**Verify:** run `build-release.ps1`, check both files exist and start.
`start-server.bat` serves without a window.

**Commit:** `build: собирать оконный и консольный бинарники`, version 0.5.1.

### Step 7 — Documentation

**Files:** `README.md`, `AGENTS.md`, `docs/architecture.md`, `CHANGELOG.md`.

**Work:**

1. README: two binaries, modes table, WebView2 requirement, connect screen,
   flags.
2. AGENTS.md: commands table, build commands, desktop package.
3. architecture.md: `internal/desktop`, server lifecycle, ownership rule.
4. CHANGELOG: `Added` windowed mode and connect screen; `Changed` default
   launch, console now via `task-board-cli.exe`.

**Verify:** every command in the docs runs as written.

**Commit:** `docs: описать оконный режим`, version 0.5.2.

## Risks and fallbacks

| Risk | Fallback |
|---|---|
| `Bind` does not work on a `SetHtml` page | Serve the connect page from a temporary `127.0.0.1:0` listener and close it after navigation |
| WebView2 needs the OS main thread | Keep `LockOSThread` and create plus run on the same goroutine |
| `Shutdown` waits on open SSE streams | 3 s deadline, then `os.Exit(0)` regardless |
| `go build -tags desktop` pulls cgo | Check `CGO_ENABLED=0`; `go-webview2` and `go-winloader` are pure Go |
| Port race on restart | Existing `EADDRINUSE` retry with `TB_RESTART_WAIT` |

## Manual checklist

From the spec, run after step 5 and again after step 6:

1. Double-click `task-board.exe` → connect screen → local board.
2. Close the window → process exits, port free.
3. `task-board-cli.exe` running → window attaches → server survives close.
4. Remote PC over LAN → PIN page → board.
5. Wrong address → error, screen stays.
6. Restart from the window → same address returns.
7. No WebView2 Runtime → message box.

## Out of scope

- `/api/pick-folder` remote guard (follow-up).
- Single-instance guard.
- Tray icon.
- Linux and macOS windows.
