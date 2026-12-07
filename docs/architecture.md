# Architecture

## High-Level Flow

```
HTTP Request → Router → Handler → Domain (todo) → File (TODO.md) → Response
                    ↓
              SSE Broadcast (folderState.clients)
```

## Packages

### `internal/config`
- `Store` — loads `~/.task-board/config.json`
- Resolves: `baseDir` (env > config > default), `port`, `pin`, `lanAccess`, `sessionSecret`
- Expands `%USERPROFILE%` in paths
- Preserves unknown keys on save

### `internal/todo`
- **Parse** — `Parse(content)` → `Doc` (preamble + sections)
- **Mutate** — `Mutate(folder, action)` → atomic write + new `Board`
- **Actions:** `add`, `edit`, `delete`, `move`, `priority`, `sort`, `clear`
- **Board payload** — `BuildBoard` → JSON for API/SSE
- **Rev** — SHA1 of file content for stale detection

### `internal/server`
- **Startup** — `loadStartup` merges CLI > env > config > defaults
- **Lifecycle** — `New`, `Start`, `Wait`, `Shutdown`. `Serve()` is the thin
  blocking wrapper used by the console entry point.
- **Routing** — `router.go` (stdlib `http.ServeMux`)
- **Static** — embedded assets via `embed.go` (`index.html`, `app.js`, `todo.css`, `favicon.svg`, `manifest.webmanifest`, `icon-192.png`, `icon-512.png`); the manifest and PNG icons make the board installable as a web app from a Chromium browser on localhost/HTTPS (a service worker is not required for Chromium to offer installation)
- **PIN gate** — 4-digit PIN, cookie (30 days), rate limit (5 attempts/min, block 5 min after 10 failures)
- **Host/Origin guard** — loopback + LAN IPs when `lanAccess=true` (default); loopback only when disabled
- **SSE** — `/events?project=...` per-folder streams, ping every 15s, max 64 clients (`MAX_SSE_CLIENTS`)
- **Watch** — `fsnotify` on `TODO.md`; debounced broadcast on change
- **Restart** — `/api/restart` re-executes same binary with same args (platform-specific in `restart_*.go`)
- **State marker** — `/api/state` returns `"app":"task-board"` so the window can tell its own server from an unrelated process on the port.

### `internal/desktop` (Windows)
- **`Window` interface** — `Run`, `Close`, `Navigate`, `Bind`.
- **`open_windows.go`** — WebView2 window (`jchv/go-webview2`, no cgo), 1280×860, centered.
- **Connect screen** — embedded HTML: "This computer" (local board or start one) vs remote address. Last address saved to `~/.task-board/window.json`.
- **Ownership** — the window attaches to a running server, or starts its own and stops it on close. Windows that attach to a remote server leave it running.
- **Restart** — the window passes `--connect <url>` via `SetRestartArgs`, so a restarted window returns to the same address.

## Data Model

```
Project (folder)
  └── TODO.md
        ├── # Tasks (preamble)
        ├── ## Backlog
        ├── ## In Progress
        ├── ## Done
        └── ## Stash (ignored by agent)
```

- Section order canonical: Backlog → In Progress → Done → Stash
- Tasks: `- [ ] text` or `- text` (checkbox optional)
- Tags: `@tag` in text (priority: `@high`, `@mid`, `@low`)

## Concurrency

- Per-folder `folderState.mu` guards watcher, clients, content
- Global `statesMu` (RWMutex) guards `states` map + `stateOrder`
- SSE client `mu` serializes writes (ping + broadcast)
- PIN gate `mu` guards per-IP state
- All domain mutations serialized per folder (single writer via `Mutate`)

## Security

- PIN required for non-loopback without valid cookie
- Host header validated against allowed names (loopback + LAN IPs when enabled)
- Origin checked (HTTP only, same host:port)
- Path traversal blocked: `projectNameRe` (`^[\p{L}\p{N}_-]+$`), `EvalSymlinks` containment check
- Junction/symlink rejection on Windows (`os.ModeSymlink`)