# AGENTS.md

## agent-task-board

### Overview
A browser kanban board on top of a plain `TODO.md`. Zero runtime dependencies.

### Commands
- `board_stats`: Returns counts per section, excluding `## Stash`.
- `board_list`: Returns task texts grouped by section.
- `board_add`, `board_edit`, `board_delete`, `board_start`, `board_done`, `board_undone`: Manipulate tasks.

### Configuration
- `project`: The project name to operate on (default: `global`).
- `include_stash`: Include tasks from `## Stash` (default: `false`).
- `limit`: Maximum number of tasks to return (default: `null`).

### Examples
```json
{
  "project": "my-project",
  "action": "board_stats"
}
```
```json
{
  "project": "my-project",
  "action": "board_list",
  "section": "Backlog",
  "include_stash": true,
  "limit": 5
}
```
```json
{
  "project": "my-project",
  "action": "board_add",
  "text": "New task text",
  "section": "Backlog"
}
```
```json
{
  "project": "my-project",
  "action": "board_done",
  "text": "Task to mark as done"
}
```
```json
{
  "project": "my-project",
  "action": "board_start",
  "text": "Task to start working on"
}
```
```json
{
  "project": "my-project",
  "action": "board_undone",
  "text": "Task to mark as undone"
}
```
```json
{
  "project": "my-project",
  "action": "board_edit",
  "text": "Task text",
  "new_text": "Updated task text"
}
```
```json
{
  "project": "my-project",
  "action": "board_delete",
  "text": "Task text"
}
```

### Compatibility
Requires Python 3 for the script and Node.js 18+ for the server and browser.

### License
0BSD

### Version
See `package.json` and `CHANGELOG.md`.