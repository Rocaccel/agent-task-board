# Configuration

## Config File

**Location:** `~/.task-board/config.json` (Windows: `%USERPROFILE%\.task-board\config.json`)

**Managed by:** `internal/config/config.go` — `Store.Load()` / `Store.Save()`

**Example:** [`config.example.json`](../config.example.json) — образец всех настроек.

## Settings

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `baseDir` | string | `%USERPROFILE%/agent-task-board` | Projects root folder |
| `port` | int | 3000 | HTTP server port |
| `pin` | string | `"0000"` | 4-digit PIN for non-local access |
| `lanAccess` | bool | `true` | Enable/disable LAN access (listen on all interfaces + accept LAN hosts). Toggled in the board settings; requires restart to apply. |
| `autoStart` | bool | `false` | Start at login via the registered autostart entry. Toggled in the board settings. |
| `sessionSecret` | string | (generated) | 64-char hex for PIN cookie signing |

## Priority Order (Highest Wins)

1. **CLI flags** (`--port`, `--dir`)
2. **Environment variables** (`PORT`, `TODO_BASE_DIR`, `MAX_SSE_CLIENTS`, `TB_RESTART_WAIT`)
3. **Config file** (`~/.task-board/config.json`)
4. **Hardcoded defaults**

## Environment Variables

| Variable | Overrides |
|----------|-----------|
| `PORT` | Server port |
| `TODO_BASE_DIR` | Projects base directory |
| `MAX_SSE_CLIENTS` | Max concurrent SSE streams (0 = unlimited, negative = disabled) |
| `TB_RESTART_WAIT` | Any non-empty value enables a retry window while the port is busy on restart |

## Path Expansion

- `%USERPROFILE%` (case-insensitive) expanded to user home in `baseDir`
- Applied in `config.Store.expand()` and `config.Store.BaseDir()`

## PIN Cookie

- Name: `tb_pin`
- Value: `expiryTimestamp.signature`
- Expiry: 30 days (`pinTTLMS`)
- `HttpOnly`, `SameSite=Lax`, `Path=/`
- Signature: HMAC-SHA256(`sessionSecret`, `"tb-pin:" + pin + ":" + expiry`)

## LAN Access

When `lanAccess=true`:
- Allows hostnames: `localhost`, `127.0.0.1`, `[::1]`, machine hostname, all non-loopback IPv4 addresses
- Cached for 30s (`lanNamesCache`)
- Host header must match `host:port` exactly