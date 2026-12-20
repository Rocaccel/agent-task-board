# AGENTS.md

## agent-task-board

### Quick reference

- **Commands** (`scripts/board.py`):
  - `stats [--project <name>]` — counts tasks per section, Stash excluded.
  - `add "<text>" [--section NAME] [--project NAME]` — add a new task.
  - `start "<text>" [--project NAME]` — move task to In Progress.
  - `done "<text>" [--project NAME]` — move task to Done.
  - `undone "<text>" [--project NAME]` — move task back to Backlog.
- **User commands** (in the assistant):
  - `"/start <text>"` — start working on a task (sets state to In Progress).
  - `"/done <text>"` — mark task as done.
  - `"/undone <text>"` — reopen task.
  - `"/add <text>"` — create a new task in Backlog (or given section).
  - `"/board"` or `"запусти доску"` — start the server and open the board.
- **MCP tools** (agent-task-board-mcp):
  - `board_stats`, `board_list`, `board_add`, `board_edit`, `board_delete`, `board_start`, `board_done`, `board_undone`.

### Details

Full agent instructions, including priority handling, rules and configuration, are in `docs/agents/agents.md`.

### Documentation

- `README.ru.md` — источник правды. Правки вносить в него, `README.md` синхронизировать из него.

### Configuration

- `project` — name of the project (default `global`).
- `include_stash` — include tasks from `## Stash` (default false).
- `limit` — maximum number of tasks to return.

### Compatibility

Requires Python 3 for the script and Node.js 18+ for the server and browser.

### License

0BSD

### Version

See `package.json` and `CHANGELOG.md`.