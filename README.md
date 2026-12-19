<div align="center">

<img src="favicon.svg" width="88" alt="Agent Task Board logo">

# Agent Task Board

*A browser kanban board on top of a plain `TODO.md`. Tasks live in files, and updates reach the browser without a reload.*

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/zero%20dependencies-—-2ea44f)](#installation)
[![License](https://img.shields.io/badge/license-0BSD-blue?style=flat-square)](LICENSE)

**v0.45.4**

[Features](#features) • [How it works](#how-it-works) • [Installation](#installation) • [Configuration](#configuration) • [Usage](#usage) • [Agent integration](#agent-integration) • [API](#api) • [Tests](#tests)

![Agent Task Board](images/board.png)

</div>

Agent Task Board shows tasks from `TODO.md` in the browser.
The server watches the files and broadcasts changes over SSE.
The board, the editor and the agent all work with the same file.

> [!NOTE]
> By default the server listens only on `127.0.0.1`.
> Local network access is enabled in the board settings.

## Features

- **One file per project.** A task's state is its section in `TODO.md`.
- **Multiple projects.** Tabs survive a page reload.
- **Live updates.** File edits reach every open tab.
- **Four columns.** Backlog, In Progress, Done, Stash.
- **Custom sections.** Any `##` heading becomes its own column.
- **Priorities.** Clicking a card cycles: none → low → mid → high.
- **Search.** The field in the header highlights matches and shows a count.
- **Task dialog.** Adding and editing happen in one modal with tag chips.
- **Drag and drop.** Cards move between columns and within them.
- **Project bar.** Tabs can be pushed left, collapsed and resized.
- **Project creation and deletion.** Deletion asks for confirmation.
- **Local network access.** Ticked with a checkbox in the settings dialog.
- **PWA.** Manifest and PNG icons: the board can be installed as an app.
- **Desktop shortcut.** A button in settings creates a `.lnk` with the board URL.
- **Agent integration.** The skill drives the board through `board.py`.

## How it works

1. Every project is a folder in `%USERPROFILE%\agent-task-board\`.
2. The folder holds a `TODO.md` file.
3. A `##` heading defines a column.
4. A line `- text` creates a task in the current column.
5. The server reads the file and serves the board over HTTP.
6. When the file changes, the server broadcasts the new board over SSE.
7. Every board has a `rev` — a hash of the file contents.
8. The server rejects an action with a stale `rev`.

> [!IMPORTANT]
> The agent does not touch the `## Stash` section.
> Only the user moves tasks out of it.

## Installation

### Install from GitHub

You can install this package directly from GitHub without publishing to npm.

```bash
# Install locally
npm install github:Rocaccel/agent-task-board
npx agent-task-board --version

# Install globally (adds a command to your PATH)
npm install -g github:Rocaccel/agent-task-board
agent-task-board --version
```

For private repositories, you need a GitHub token. Set it via git config:

```bash
git config --global credential.helper store
# Then run npm install, it will prompt for username/token
```

> **Note:** When installing from git, npm runs the `prepare` script. This may take a few seconds as it copies files and sets permissions.

### Requirements
- Node.js 18 or newer
- Git
- (Tests only) Python 3, Playwright and Edge/Chromium

### Requirements

- Node.js 18 or newer.
- Git.
- Python 3, Playwright and Edge or Chromium — for tests only.
- Windows — for the autostart scripts.

There are no npm dependencies. `npm install` is not needed.

### Running

```bash
git clone https://github.com/Rocaccel/agent-task-board.git
cd agent-task-board
node server.js
```

Open `http://localhost:3000/`.

On first run the server creates `%USERPROFILE%\agent-task-board\global\TODO.md`.
With no tabs open, the board shows an empty state.
Press **+** and tick the projects you want.

## Configuration

### Port

The default port is `3000`.

Change the port in the settings dialog: **⚙ → System → Server port**, then press **Restart server**. One button saves the port and restarts the server. After the restart the server listens on the new port and the page switches to it on its own. The setting is stored in `%USERPROFILE%\.task-board\config.json` as `port`.

The `PORT` environment variable takes precedence over the setting. If it is set, the port field in the dialog is disabled.

Alternatively, set the `PORT` variable before starting.

PowerShell:

```powershell
$env:PORT = '3010'
node server.js
```

Command prompt:

```bat
set PORT=3010&& node server.js
```

Open `http://localhost:3010/`.

### Live connection limit

Each open connection holds a folder watcher.
The default limit is 64 connections.
Change it with the `MAX_SSE_CLIENTS` variable.

```powershell
$env:MAX_SSE_CLIENTS = '32'
node server.js
```

### Tasks directory

The default path to projects is `%USERPROFILE%\agent-task-board\<project>\TODO.md`.

Set your own directory with the `TODO_BASE_DIR` environment variable:

```powershell
$env:TODO_BASE_DIR = 'C:\some\other\path'
node server.js
```

Or set it in the board settings: **⚙ → Board settings → Projects directory → Save**, then press **Restart server** in the same dialog.
The 📁 button next to the field opens the system folder picker.
The port is set next to it, on the **System** tab. Changes from the UI are written to `%USERPROFILE%\.task-board\config.json`. A sample of this kind ships in the repository as `config.example.json`. CLI flags and environment variables take precedence over the settings file.

The `global` project is created automatically and cannot be deleted.

### Command-line flags

```bat
node server.js [--port N] [--dir PATH] [--lan] [--log] [--version]
```

- `--port N` — server port. The port field in settings is locked.
- `--dir PATH` — projects directory.
- `--lan` — allow local network access.
- `--log` — write server addresses and errors to log files.
- `--version` — print the version and exit.

Port precedence: `--port` > `PORT` > `config.json` > 3000.
Directory precedence: `--dir` > `TODO_BASE_DIR` > `config.json` > `%USERPROFILE%\agent-task-board`.
The settings folder can be changed with the `TASK_BOARD_CONFIG_DIR` environment variable.

### Restart

The **⚙ → Board settings → Restart server** button saves the open tab's settings and restarts the server.
The board reconnects on its own.
Use it after changing the tasks directory, the port or the access mode.
When the port changes, the page opens the new address by itself.
The `restart-server.bat` script does the same from the command line: it stops the old `node server.js` and starts a new one through `start-server.vbs`.

The server version is shown at the bottom of the settings dialog: `Task Board v…`.

### Logs

With the `--log` flag the server writes addresses and errors to `%USERPROFILE%\.task-board\log\`.
Each run creates its own file. The active file is never deleted.
The **⚙ → Board settings → System → Clear log files** button deletes old files.

### Local network access

By default the board is available only on this computer.
To open it from a phone or another device:

1. Open **⚙ → Board settings**.
2. Tick **Allow access from the local network**.
3. Press **Save**, then **Restart server**.
4. Open the address shown under the checkbox, for example `http://192.168.1.10:3000/`.

The setting is stored in `%USERPROFILE%\.task-board\config.json` as `lanAccess`.
In this mode the server listens on all network interfaces.

### PIN for network access

When local network access is on, you can protect the board with a four-digit PIN:

1. In the same settings dialog, find the **PIN code** field.
2. Enter 4 digits (for example `1234`). The value `0000` turns protection off.
3. Press **Save**. The PIN takes effect at once; no restart is needed.
4. On the first visit from another device a PIN prompt appears.
5. After entering the right PIN, the device gets a cookie for 30 days. No need to enter it again.

The setting is stored in `%USERPROFILE%\.task-board\config.json` as `pin`.
The field is masked with dots; the **👁** button reveals the digits.

> [!WARNING]
> Without a PIN (`0000`) any device on the network can open and change tasks.
> The PIN travels over plain HTTP — use a VPN on untrusted networks.
> After 5 failed attempts per minute an IP is blocked for 5 minutes.
> On this computer (`localhost`) the PIN is never asked for.

Windows may ask for firewall permission for Node.js.
Allow access for private networks.
To close access again, untick the box and restart the server.

### Autostart on Windows

The **General** tab of the settings dialog has an **Autostart at system startup** checkbox.
It applies as soon as it is saved; no restart is needed.
The line under the checkbox shows whether the entry is registered in the system.

What gets created per platform:

- Windows — a `TaskBoard` entry in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, launched through `start-server.vbs` with no console window.
- macOS — `~/Library/LaunchAgents/com.taskboard.plist`.
- Linux — `~/.config/autostart/taskboard.desktop`.

A fallback that avoids editing the registry — **Task Scheduler**:

1. Open **Task Scheduler**.
2. Create a task named **Task Board**.
3. Trigger — **At log on**.
4. Action — **Start a program**.
5. Program — `wscript.exe`.
6. Arguments — the full path to `<path to repository>\start-server.vbs`.
7. Turn off the execution time limit.

## Usage

### Projects and tabs

- The **+** button opens the project picker.
- A checkbox opens or closes a tab.
- The dialog stays open after clicking a checkbox.
- The **Close** button closes the dialog.
- **Create project** makes a new project.
- The delete cross appears when you hover a row.
- Deleting a project asks for confirmation.
- Tabs can be reordered by dragging.
- The active project is kept in the page URL.
- **⚙ → Board settings → Theme** switches the tab bar: on top or as a vertical list on the left.
- The **‹** button collapses the left bar, leaving the active project name next to it.
- The left bar is resized by dragging its right edge, from 160 to 480 pixels.
- A card can be dropped on another project's tab: it moves to that project's first section and is removed from the original one.
- Tab position, width, collapsed state and order are stored in the browser.

### Tasks

- **+** in a column opens the add dialog.
- Enter saves the task. Shift+Enter inserts a line break, which collapses into a space.
- The **Cancel** button or **Esc** closes the dialog without saving. Clicking the backdrop does not close it.
- A new task goes to the top of the column.
- Dragging changes the column or the order.
- Clicking a card changes its priority.
- **⇅** sorts the column by priority.
- The pencil opens the same dialog in edit mode: **Save** saves, an empty field closes it without asking.
- The chips under the field set `@high`, `@mid`, `@low` and `@loop`; a tag typed by hand lights up its chip.
- **✕** on Done clears the column with confirmation.
- Cards tagged `@loop` survive the clear.

### Live updates

The dot in the header shows the connection state.
Editing `TODO.md` refreshes the board without a reload.
An open task dialog is preserved and closed by hand.
If the file changed before the action was sent, the server returns `409`.
The board shows the current state of the file.

### TODO.md format

```markdown
# Tasks

## Backlog
- Доработать кнопку @high
- Разобраться с пикером

## In Progress
- Перенос карточек мышкой

## Done
- Фавикон

## Stash
- Провести нагрузочные тесты
```

- A section defines the task state.
- The priority is a tag at the end of the line: `@high`, `@mid`, `@low`.
- The tag `@medium` is read as `@mid`.
- Lines `- [ ]` and `- [x]` are read, but on edit they become `- text`.
- A `- ` line before the first heading is not a task.
- Repeating a heading merges its lines into one column.
- Section names are compared without case.
- CRLF line endings are preserved.

## Agent integration

The `task-board` skill lives in `skill/task-board`.
Copy the folder into your OpenCode configuration:

```bat
xcopy /E /I skill\task-board "%USERPROFILE%\.config\opencode\skills\task-board"
```

The `board.py` script takes `--project`.
It defaults to `global`.

```bash
python board.py stats --project my-proj
python board.py start "задача" --project my-proj
python board.py done "задача" --project my-proj
python board.py undone "задача" --project my-proj
```

Rules:

- Move a task to `In Progress` before working on it.
- Move it to `Done` when it is done.
- The agent does not process `## Stash`.
- `TODO.md` is not committed separately from other task edits.

## API

By default the server listens on loopback only.
With local network access enabled, it listens on all interfaces.
State-changing requests require `Content-Type: application/json`.
A foreign `Origin` is rejected.
The `Host` header must point at loopback and the server port.
In local network mode this computer's addresses and its name are also allowed.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/board?project=…` | board as JSON |
| `POST` | `/api/board` | an action on `TODO.md` |
| `GET` | `/events?project=…` | SSE stream |
| `GET` | `/api/projects` | project list |
| `POST` | `/api/projects` | create a project |
| `DELETE` | `/api/projects` | delete a project |
| `POST` | `/api/restart` | restart the server |
| `GET` | `/api/state` | version, live connections and recent refusals |
| `GET` | `/api/config` | current settings (baseDir, lanAccess, pin, lanUrls, bootId) |
| `POST` | `/api/config` | save settings (baseDir, lanAccess, pin) |
| `POST` | `/api/pin` | check the PIN (LAN clients only) |

Body of `POST /api/board`:

```json
{"project": "my-proj", "rev": "…", "action": "add", "section": "Backlog", "text": "Новая задача"}
```

Actions:

- `add {section, text}` — add a task.
- `edit {section, index, text}` — replace the text.
- `delete {section, index}` — delete a task.
- `move {from, to}` — move a task.
- `priority {section, index}` — change the priority.
- `sort {section}` — sort the column.
- `clear {section}` — clear the column, keeping `@loop`.

Body of `POST /api/config`:

```json
{"baseDir": "C:\\path\\to\\projects", "lanAccess": true, "pin": "1234", "port": 3010}
```

Fields: `baseDir` (required), `lanAccess` (boolean, optional), `pin` (a 4-digit string, optional), `port` (an integer from 1 to 65535, optional). PIN `0000` turns protection off. The PIN applies at once; changing `baseDir`, `lanAccess` or `port` requires a restart (the `restartRequired` flag in the response). A port set with `--port` or the `PORT` variable is not saved: the response reports `portLocked`.

`GET /api/config` returns the current port in `port`, the saved one in `savedPort`, the lock flag in `portLocked` and the server version in `version`.

Body of `POST /api/pin`:

```json
{"pin": "1234"}
```

It returns `200 {ok: true}` and sets an `HttpOnly` cookie `tb_pin` for 30 days. On error it returns `401` or `429`.

A successful response contains the board.
A mismatched `rev` gives `409` and the current board.
Other codes: `400`, `401`, `403`, `405`, `413`, `415`, `429`, `503`.

Every response carries the headers `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Content-Security-Policy`.
Static files are served with `ETag` (sha256) and `Cache-Control: private, must-revalidate`; a request with a matching `If-None-Match` gets `304`.

`GET /api/pick-folder` opens the system folder picker and returns `{"path": "..."}`.
An empty string means the dialog was closed without a choice. Local machine only; a second call while the dialog is open gives `409`.

`POST /api/desktop-shortcut` creates a desktop shortcut with the current board URL and returns `{"ok": true, "path": "..."}`.
Local machine only.

## Tests

```bash
powershell -File scripts/test.ps1   # all suites in order, fails on the first error
node test/unit.js          # 67 checks of domain logic and server structure
node test/speed.js          # API response timing on a 200-task board, log and comparison with the previous run
python test/api.py         # 103 HTTP contract checks, port 3012
python test/lan.py         # 18 local network access checks: modes, Host/Origin, port 3013
python test/port.py         # 22 port change and server switchover checks, ports 3014–3016
python test/e2e.py         # 186 UI checks, port 3011
python test/skill.py       # board.py checks and comparison of the installed copy
node test/sse.js my-proj   # initial state and a push after a file edit
python test/reconnect.py   # reconnect after a server restart, port 3010
```

`e2e.py` and `reconnect.py` need Playwright and an Edge or Chromium browser.
`skill.py` compares the installed copy with the repository.
The install path is set with the `SKILL_INSTALL_DIR` variable.

The speed checks write timings to `test/speed.log` and compare the current run with the previous one: 50% or more slower than the last run — it fails.

## Build

The `scripts/build-release.ps1` script creates a release zip archive for the project. It copies the required files into `release/vX.Y.Z/` and `release/latest/`, then creates `release/X.Y.Z.zip`. Run it with:
```bash
powershell -File scripts/build-release.ps1
```

## Troubleshooting

- **Port is taken.** Set a different `PORT`.
- **The board does not refresh.** Run `restart-server.bat`.
- **Response `409`.** Reload the board and repeat the action.
- **A project is gone.** Check the folder in `%USERPROFILE%\agent-task-board\`.
- **The connection does not open.** Check that the server listens on loopback.
- **The board does not open from another device.** Enable local network access and restart the server. Allow Node.js through the firewall for private networks.
