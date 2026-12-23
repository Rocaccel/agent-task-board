---
name: task-board
description: OpenCode integration with the agent-task-board kanban over TODO.md — startup stats on project entry, /done, /undone, /start commands, "запусти доску" (start the server and open the board in the browser), and Dream Cycle "seems done?" suggestions. Use when the user asks for task/progress stats, says "/done", "/undone" or "/start" with a task description, says "запусти доску", starts work on a project that has a board (a folder with TODO.md under %USERPROFILE%\agent-task-board), or after notable session progress (new files, passing tests, commits) that may match pending tasks. Russian phrases "статистика по задачам", "что по задачам", "сделай задачу" also trigger it.
license: 0BSD
compatibility: Requires Python 3 for scripts/board.py; the "start the board" rule additionally needs Node.js 22+ running the board server and a browser. Works in OpenCode and other agentskills.io-compatible harnesses.
---

# Task Board Integration

Keeps the `TODO.md` kanban in sync with what the agent actually did. The board
server (`node server.js` in agent-task-board) watches the file, so every edit
below reaches the open browser over SSE automatically — no server calls needed.

Canonical source: `skill/task-board/` in the agent-task-board repo — edit
there and copy the folder over the installed copy at
`~/.agents/skills/task-board` to keep them in sync. When that copy exists,
`python test/skill.py` fails on drift; `SKILL_INSTALL_DIR` overrides the path.

> **Rule (2026-11-09): the `## Stash` section is NOT processed by the agent.**
> Stash tasks are excluded from stats totals, from `/done` matching, and from
> Dream Cycle suggestions. Moving a task out of Stash is the user's call only.

> **Rule (2026-11-10): before starting a task, move it to In Progress.**
> Run `start "<text>"` as the first step of working on any Todo task. The
> script moves the line into `## In Progress` (creating the section if the
> file has none). A query that matches only Stash tasks is refused with
> exit 2 and a note about the Stash rule.

> **Rule (2026-11-10): re-read TODO.md after every completed task.**
> The file is edited concurrently (user, browser, SSE). Never assume its
> state from memory — run `stats` or read the file again after each `done`,
> before picking the next task.

> **Rule (2026-11-10): "запусти доску" → start the server and open the board.**
> On this command the agent: (1) reads the port — `PORT` or `--port` when the
> server runs with them, else `port` in `%USERPROFILE%\.task-board\config.json`
> (default 3000; the settings folder itself moves with `TASK_BOARD_CONFIG_DIR`),
> (2) starts the server in the background unless `GET /api/config` on that port
> already answers: run `node server.js` from the agent-task-board repo, or the
> installed `agent-task-board` CLI with `--no-browser` — without that flag the
> CLI opens `localhost:3000` itself, ignoring the config port and `?project=`,
> (3) opens the board for the **current project** in the default browser:
> `http://localhost:<port>/?project=<percent-encoded project name>` (on Windows
> `Start-Process <url>`). Report the URL to the user.

> **Rule (2026-11-14): no separate commit for `TODO.md`.**
> If `TODO.md` changed, do not commit it on its own — fold it into the same
> commit as the other changes of that task.

> **Rule (2026-11-11): pick Todo tasks by priority, highest first.**
> When choosing the next task to work on, take `@high` cards first, then
> `@mid`, then `@low`, then untagged cards — ties keep file order. If no
> Todo task carries a priority tag at all, simply work in file order.

> **Rule (2026-11-29): task texts come from `board_list`, not from `stats`.**
> `stats` returns counts. `board_list` returns the task texts grouped by
> section, with optional `section` filter, `include_stash` and `limit`.
> Without the MCP server, read `TODO.md` for the texts.

## Where TODO.md lives

The board file is `~/agent-task-board/<project>/TODO.md`, not a `TODO.md`
inside the repo you work in. The project name mirrors the repo folder name
(`agent-task-board`, `memmd-mcp`); `global` is the default. The server reads
the same root, and that root moves: `--dir` beats `TODO_BASE_DIR`, which
beats `baseDir` in `%USERPROFILE%\.task-board\config.json`, which beats
`~/agent-task-board`. `board.py` always writes to `~/agent-task-board`, so
with a different server root the script edits a file nobody looks at. Read
the root first — `GET /api/config` returns `baseDir`, the UI shows it as
`⚙ → Board settings → Projects directory` — and tell the user when the two
disagree instead of guessing.

## Script

Board edits go through the script or the MCP tools — do not hand-edit
`TODO.md` for these flows. Run the script from the skill folder, the
directory holding this `SKILL.md` (`~/.agents/skills/task-board`, or
`skill/task-board/` in the repo): the repo's own `scripts/` folder holds
no `board.py`.

```bash
python scripts/board.py stats  [--project NAME]      # default: global
python scripts/board.py add   "<text>" [--section NAME] [--project NAME]
python scripts/board.py start  "<text>" [--project NAME]
python scripts/board.py done   "<text>" [--project NAME]
python scripts/board.py undone "<text>" [--project NAME]
```

- `add "<text>"` → add a new task to a section. `--section` defaults to
  `Todo`. Creates the section when missing. Use it to put a new card on the
  board; use `start`/`done`/`undone` only for moving an existing task.
- Новая карточка добавляется в начало выбранной секции.
- Exit codes: `0` — ok, including no-ops and `stats` on a missing file;
  `1` — error (missing file for a move, no active tasks, bad input);
  `2` — no unique match: ambiguous or nothing close, candidates printed.

## MCP tools

The `task-board` MCP server (from the agent-task-board-mcp repo) exposes the
same board flows as tools. When the server is connected, prefer the tools:

- `board_stats` — counts per section; Stash excluded.
- `board_list` — task texts grouped by section; optional `section` filter,
  optional `include_stash`, optional `limit`.
- `board_add`, `board_edit`, `board_delete`, `board_start`, `board_done`,
  `board_undone` — add / edit / delete / move / finish / reopen.

The script stays the fallback for shells where the MCP server is not running.

## Startup Stats (project entry)

On entering a project that has a board (`~/agent-task-board/<project>/TODO.md`),
run `stats` and show its output to the user verbatim. Then list the task texts
with `board_list` (grouped by section; Stash is skipped unless the user asks).
If the session produced notable activity — files created, tests run, commits —
append a one-line "Recent activity:" note under it,
e.g. `— created server.js → matches "build kanban server"`. Nothing else fires
automatically.

## User Commands

- `"/done <text>"` → run `done`. Script finds the best fuzzy match among
  non-Stash tasks and moves the line into `## Done`. On exit `2`, review the printed
  candidates: if one is clearly the task the user meant, re-run with its exact
  text; otherwise show the candidates and ask which one.
- `"/undone <text>"` → run `undone`, moves the task back from Done to Todo
  (same matching rules).
- `"/add <text>"` → run `add`, adds a new task to a section (default Todo;
  creates the section when missing). This is the entry point for a new card.
- `"/start <text>"` → run `start`, moves the task to In Progress (same
  matching rules; no-op if it is already there).
- `"запусти доску"` / `"/board"` → start the server and open this project's
  board in the browser (rule above).
- No other automation without explicit user confirmation.

## Dream Cycle (occasional sync)

Once per session, after notable progress, compare what was actually done
against pending tasks (Todo / In Progress / other non-Done, non-Stash
sections). Suggest completion **only when confidence exceeds 80%** — the
activity must clearly correspond to the task text (near-exact description
match, all deliverables of the task exist and work, tests for it pass):

> "Я создал `src/components/Header.jsx` — похоже, задача «Create Header
> component» выполнена. Отметить? (y/n)"

- User confirms (`y`/«да») → run `done` for that task → SSE updates the board.
- User declines or ignores → do nothing, no repeats in this session.
- Never propose anything from `## Stash`, never touch Stash tasks.

## Confidence Ladder

| Signal | Confidence |
|---|---|
| Task text names exactly what was created/verified | >80% → suggest |
| Part of the task is done, rest unverifiable | <80% → do not suggest, ask instead |
| Only "feels related" | do not mention |

## Tests

`python test/skill.py` in the agent-task-board repo exercises the script:
stats with Stash exclusion, done/undone matching, ambiguity and refusal
exit codes, CRLF preservation, missing file. It also compares the installed
copy with the repo and fails on drift.
