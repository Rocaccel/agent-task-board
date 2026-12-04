# Windowed Mode with WebView2 — Design

**Date:** 2026-12-04
**Status:** Approved
**Version:** 0.5.0

## Goal

The project currently runs only as a console HTTP server. This design adds a
windowed application for Windows. The window hosts the existing frontend in
WebView2, so no frontend rewrite is needed.

Console mode stays available, but only through an explicit entry point. The
default launch of the windowed binary shows a window.

## Non-Goals

- Linux and macOS windows. The desktop package is behind an interface so they
  can be added later without touching callers.
- A tray icon.
- A native menu bar.
- Rewriting the frontend.

## Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | Two binaries: `task-board.exe` (window) and `task-board-cli.exe` (console) | A GUI-subsystem binary cannot print to a console. Two binaries avoid hiding or reattaching a console. |
| 2 | Window engine: `github.com/jchv/go-webview2` | Pure Go, no cgo. Keeps the single-binary, no-toolchain build. Windows only. |
| 3 | Local server ownership: hybrid | The window attaches to a running server, or starts its own and stops it on close. Works with and without the scheduler. |
| 4 | Connect screen on every launch | The board server may run on another PC. The user picks the address each time. |
| 5 | Connect screen is an embedded HTML page | Same visual language as the board, no extra Win32 dialog code. |
| 6 | Last address in `~/.task-board/window.json` | A separate file. Writing `config.json` from the window could clobber concurrent server writes. |
| 7 | Missing WebView2 Runtime: message box and exit | No half-working fallback. |

## Architecture

### Binaries and build tags

Both binaries build from the same package tree. A build tag selects the entry
mode.

```
main.go          common flag parsing, version, dispatch
mode_desktop.go  //go:build desktop        → runWindowed()
mode_console.go  //go:build !desktop       → runConsole()
```

Build commands:

```powershell
go build -tags desktop -ldflags "-H=windowsgui -s -w" -o task-board.exe .
go build -o task-board-cli.exe .
```

`go test ./...` and the test harness build without the tag and therefore test
the console binary. No test changes are needed for the build split.

### Server lifecycle API

`server.Serve()` currently mixes construction and blocking serving. Split it:

```go
type Options struct {
    Port    int
    BaseDir string
    Lan     bool
}

type App struct { /* existing startup state */ }

func New(opts Options) (*App, error)      // resolve settings, build mux
func (a *App) Start() (addr string, err error) // bind, serve in a goroutine
func (a *App) Wait() error                // block until the server stops
func (a *App) Shutdown(ctx context.Context) error
func (a *App) URL() string

func ResolvePort(cliPort int) int         // cliPort > env > config > 3000
```

`Serve(port, dir string, headless, lan bool)` keeps its signature and becomes
`New` + `Start` + `Wait`. The console binary and existing tests keep working.

`Start` binds the listener synchronously, so the caller knows the real address
before opening the window. The `EADDRINUSE` retry loop moves into `Start`.

The process still assumes one `App` per process. The existing package-level
state (`states`, `bootID`, `recentErrors`) is unchanged.

### State marker

`/api/state` gains `"app": "task-board"`. This is how the window tells its own
server apart from an unrelated process on the same port. Existing keys are
unchanged.

### Desktop package

```
internal/desktop/
  desktop.go      Window interface, Open, Options
  open_windows.go //go:build windows && desktop   WebView2 implementation
  open_stub.go    //go:build !(windows && desktop)  returns ErrUnsupported
  probe.go        URL normalization, local and remote probes
  probe_test.go
  state.go        window.json read and write
  connect.html    embedded connect screen
  connect.go      connect screen rendering and bindings
  msgbox_windows.go //go:build windows   native error box
```

```go
type Window interface {
    Run()                     // blocks until the window closes
    Close()
    Navigate(url string)
    Bind(name string, fn any) error
}

type Options struct {
    Title  string
    Width  int
    Height int
    HTML   string
}

func Open(opts Options) (Window, error)
```

The Windows implementation:

- `runtime.LockOSThread()` is called by `runWindowed` before opening the window.
- `webview2.NewWithOptions` with `DataPath` set to
  `%LOCALAPPDATA%\agent-task-board\webview2`.
- The window is 1280×860, centered, title `Task Board`.
- `NewWithOptions` returns `nil` when WebView2 is missing. `Open` maps that to
  `ErrNoRuntime`.

### Connect screen

The window opens on `connect.html` rendered with `SetHtml`. Placeholders are
filled in Go before the window is created:

| Placeholder | Value |
|---|---|
| `{{LOCAL_LABEL}}` | `Open local board`, `Start local server`, or `Port <n> is busy` |
| `{{LOCAL_URL}}` | `http://127.0.0.1:<port>/` |
| `{{LAST_ADDRESS}}` | last remote address, or empty |
| `{{ERROR}}` | startup error, or empty |

Two bindings:

```go
connectLocal() (string, error)          // ensure local server, return URL
connectRemote(address string) (string, error) // validate, probe, return URL
```

Each binding returns the URL to open. On success the binding calls
`w.Dispatch(func() { w.Navigate(url) })`. On failure it returns an error and
the page shows the message without leaving the screen.

The page shows a spinner and disables both buttons while a call is in flight.

### URL normalization

`NormalizeAddress(raw string) (string, error)`:

1. Trim spaces.
2. If the value has no `://`, prepend `http://`.
3. Accept only `http` and `https`; reject everything else.
4. Require a non-empty host.
5. If no port is present, use 3000.
6. Keep path, query and fragment; default the path to `/`.

Examples:

| Input | Output |
|---|---|
| `192.168.1.5` | `http://192.168.1.5:3000/` |
| `192.168.1.5:4000` | `http://192.168.1.5:4000/` |
| `https://board.example.com` | `https://board.example.com:3000/` |
| `ftp://host` | error |

### Probes

**Local** (`ProbeLocalURL`): `GET <url>/api/state` with a 2 s timeout. The
server is ours only when the response is 200 JSON with `"app":"task-board"`. A
different process on the port is not ours.

**Remote** (`ProbeRemote`): any HTTP response counts as reachable, including
401 and the PIN page. The PIN page is HTML, not JSON, and that is expected. Only
a transport error means unreachable.

### Ownership and lifecycle

```
runWindowed()
  LockOSThread
  port := server.ResolvePort(cliPort)
  localUp := ProbeLocalURL("http://127.0.0.1:" + port)
  html := renderConnect(localUp, lastAddress, startupError)
  win := desktop.Open(...)
  win.Bind(connectLocal, connectRemote)
  win.Run()                     // blocks
  if owned { app.Shutdown(3s) }
```

`runWindowed` passes `--port`, `--dir` and `--lan` to `server.New`, so the local
server uses the same settings as the console binary. `--connect` is defined in
the shared flag set and ignored by the console binary.

`connectLocal`:

1. If `ProbeLocalURL` succeeds, return the local URL.
2. Otherwise call `server.New` + `Start`. Mark `owned = true`.
3. On `EADDRINUSE` for a non-board process, return the error to the page.

`connectRemote`:

1. `NormalizeAddress`.
2. `ProbeRemote`.
3. Save the address to `window.json`.
4. Return the URL.

Window close always ends the process. A window that attached to an external
server does not stop it.

### Restart

`/api/restart` re-executes the current binary with the same arguments. In the
window this would show the connect screen again. To avoid that:

- `server.SetRestartArgs(args ...string)` stores extra arguments.
- `restartCommand` drops any existing `--connect` pair from `os.Args[1:]`, then
  appends the stored arguments.
- The window calls `server.SetRestartArgs("--connect", url)` after a successful
  connection, when it owns the server.

A restarted window process therefore returns to the same address. When the
window attached to a server owned by another process, that process restarts and
the window reloads on the new `bootId`.

## Error Handling

| Situation | Behavior |
|---|---|
| WebView2 Runtime missing | Message box, exit code 1 |
| Local port busy by another app | Connect screen shows the error, stays open |
| Remote unreachable | Connect screen shows the error, stays open |
| Invalid address | Inline validation message |
| `--headless` passed to `task-board.exe` | Message box: use `task-board-cli.exe`, exit code 1 |
| Server start failure | Message box, exit code 1 |
| `window.json` unreadable | Empty state, no error |

The windowed binary has no `stderr`. `server.SetLogFile(path)` makes `logError`
append to `~/.task-board/task-board.log`. The file rotates to `.1` at 1 MiB.
The console binary does not set a log file.

## Security Notes

- Bindings stay available after navigation, because the webview injects them on
  every page. Both bindings only validate and navigate; they expose no file or
  process access.
- The local probe requires the `app` marker. The window never attaches to an
  unknown process on the port.
- Remote connections use the existing PIN gate. The WebView2 profile is stable,
  so the PIN cookie survives window restarts.
- `/api/pick-folder` has no remote guard. The frontend hides the button for
  remote clients, but the endpoint itself remains reachable from the LAN. Out
  of scope here; tracked as a follow-up.

## Testing

**Go tests**

- `internal/server`: `/api/state` includes the `app` marker; `New` + `Start` +
  `Shutdown` opens and closes a listener.
- `internal/desktop`: `NormalizeAddress` table test; `ProbeLocalURL` against
  `httptest` (marker present, marker absent, no server); `ProbeRemote` against
  `httptest` (200, 401, unreachable).

**Python suite**

- `test/api_go.py`: assert `app == "task-board"` in `/api/state`.

**Manual checklist**

1. Double-click `task-board.exe`. Connect screen appears, local server starts,
   board loads.
2. Close the window. The process exits and the port is free.
3. Start `task-board-cli.exe`, then `task-board.exe`. The window attaches and
   the console server survives window close.
4. Connect to a second PC over LAN. PIN page appears, board loads after the PIN.
5. Enter a wrong address. The error shows and the screen stays.
6. Restart the server from the window. The window returns to the same address.
7. On a machine without the WebView2 Runtime, open the window. Message box
   appears.

**Not automated:** the window itself. It needs an interactive desktop session.

## Migration

- `scripts/build-release.ps1` builds both binaries into `release/vX.Y.Z/` and
  `release/latest/`.
- `scripts/start-server.bat` and `restart-server.bat` switch to
  `task-board-cli.exe serve --headless`.
- The Windows scheduled task must point to `task-board-cli.exe`. Pointing it at
  `task-board.exe` would open a window at every login.
- POSIX scripts are unchanged; the desktop build is Windows only.
- `README.md`, `AGENTS.md`, `docs/architecture.md` and `CHANGELOG.md` describe
  the two binaries and the new default.
- Version: 0.5.0. The default launch behavior changes.

## Known Limitations

- Two windows on one local server: closing the owner window stops the server for
  both.
- One WebView2 profile per user. PIN cookies are shared across addresses.
- The connect screen cannot be reopened without restarting the window. The
  process restarts into the same address by design.
- No single-instance guard. Two windowed launches can race on the port; the
  loser shows a start error.

## Rejected Alternatives

| Alternative | Why rejected |
|---|---|
| `webview/webview_go` | Requires cgo and system toolchains. Breaks the static build. |
| Single binary hiding its own console | A brief console flash on double-click. |
| Single GUI binary with `AttachConsole` | PowerShell returns immediately and Ctrl+C does not stop the server. |
| Browser `--app` window | Not an application window. Depends on an installed browser. |
| Wails | Framework overhead for wrapping an existing server. |
| Native Win32 connect dialog | More code, inconsistent look, harder to validate. |
