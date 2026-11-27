# Task Board Design Concept

## Overview
A real-time kanban task board that reads from a `TODO.md` file in a specified project folder. Updates are pushed via Server-Sent Events (SSE) for live reflection in the browser. Designed to integrate with OpenCode for autonomous task tracking.

## Core Design Principles
- **File-based**: No database. All state lives in `TODO.md`.
- **Real-time**: SSE pushes updates instantly when the file changes.
- **OpenCode-aware**: OpenCode can read, update, and optionally auto-suggest task completion based on project activity.
- **Minimal UI**: State lives in the section a task sits in — no checkboxes, no timers or complex metadata.
- **Drag & Drop**: Reorder tasks and move between columns via drag & drop.

## TODO.md Format

Four fixed columns:

```markdown
# Tasks

## Backlog
- Task description @high
- Another task @mid

## In Progress
- Active task @low

## Done
- Completed task
- Another finished item

## Blocked
- Waiting on design team @agent:designer
```

### Task Line Syntax
`- description` — a plain string, no checklist markers (rule 2026-11-10)
- **State = section**: a task in `## Done` is done, anywhere else it is not;
  the card text is never struck through
- `@priority` is one of: `@high`, `@mid`, `@low` (legacy `@medium` = `@mid`)
- Tags `@agent:name` optional for assignee tracking
- Legacy `- [ ]` / `- [x]` lines still parse; the checkbox is dropped the next
  time the line is rewritten
- A task exists only inside a `## ` section: a `- ` line before the first
  heading is preamble — neither the board nor the skill script counts it

### Column Behavior
- **Backlog** → **In Progress**: Move task into work
- **In Progress** → **Done**: Move to Done column (that alone marks it done)
- **Done** → **Backlog**: `/undone` moves it back to work
- **Blocked**: tasks here are **not processed by the agent** (rule 2026-11-09) — it must skip them in stats, suggestions, and `/done` matching; only the user moves tasks out of Blocked
- **Drag & Drop**: Reorder tasks within a column (changes position in MD)
- Columns are created on demand: dropping a task into a missing section adds its `##` heading

## Priority System
- `@high` — blocks progress, urgent
- `@mid` — current sprint focus (click cycles `none → @low → @mid → @high → none`,
  the column does not re-order on click)
- `@low` — when time permits
- No emoji needed; tag at end of line handles priority

## OpenCode Integration (implemented: skill `task-board`)

> Rule (2026-11-09): anything in the `## Blocked` section is **not processed by the agent** — excluded from stats, `/done` matching, and Dream Cycle suggestions. Moving a task out of Blocked is the user's call.

Skill location: `skill/task-board/` in this repo (`SKILL.md` + `scripts/board.py`); install by copying the folder into `~/.config/opencode/skills/`. All file edits go through the script; the board server's `fs.watch` pushes them to the browser over SSE.

Script: `python scripts/board.py stats|done|undone|start [text] [--project NAME]` (default: `global`)
- `start` moves a task from Backlog into `## In Progress` (creates the section if missing)
- Fuzzy match by task text; Blocked tasks never match (exit `2` with candidates + rule explanation)
- Exit codes: `0` ok, `1` error, `2` ambiguous
- Edits preserve line endings (CRLF-safe); idempotent (`already done` is a no-op)

### Level 1: Startup Stats
When OpenCode enters a project folder, it reads `TODO.md` and displays:
```
Project: my-awesome-app

Tasks: 7 total
  ✅ Done: 3
  🟡 In Progress: 2
  ⚪ Backlog: 2

Recent activity:
  - researcher updated "setup lint" → Done
```

### Level 3: Dream Cycle (Occasional Sync)
Once per session, OpenCode analyzes recent project activity and may suggest:
> "I just created `src/components/Header.jsx` — does this mean 'Create Header component' is done? (y/n)"

- If user confirms → updates `TODO.md` → SSE pushes → browser updates
- If user ignores or says no → nothing changes
- Only triggers when confidence >80% (matching file creation / test results / commit messages to a task description)

### User Commands
- `"/done task description"` → finds matching task in `TODO.md`, moves it into `## Done`, saves, triggers update
- `"/undone task description"` → moves the task back from Done to Backlog
- `"/start task description"` → moves the task into `## In Progress` before work begins
- No other automation without explicit user confirmation

## HTTP API (implemented)

- Loopback only: the server listens on `127.0.0.1`; every request must carry a loopback `Host` with the server port, otherwise `400 invalid host` (DNS rebinding). Mutations additionally require `Content-Type: application/json` (`415` otherwise) and a same-origin or absent `Origin` (`403` otherwise); a body over 1 MB → `413`.
- `GET /api/board?project=...` → `{ folder, exists, rev, sections: [{ name, tasks: [{ index, text, done, tags }] }] }` — `done` is true only for tasks in the `Done` section; `rev` fingerprints the file content
- `POST /api/board` with JSON `{ project, rev, action, ... }` — `rev` comes from the last rendered board; on mismatch (the file changed outside) the answer is `409 { error: "stale board", board }` with the current board:
  - `{ action: "move", from: {section, index}, to: {section, index} }` — same section = reorder; target index is counted after removal
  - `{ action: "priority", section, index }` — cycles the tag on the task line `none → @low → @mid → @high → none` (legacy `@medium` counts as `@mid`); no re-ordering happens (auto-sort removed 2026-11-10)
  - `{ action: "sort", section }` — manually re-orders the section's task lines by priority rank (stable within a rank); wired to the `⇅` button
  - `{ action: "add", section, text }`
  - `{ action: "delete", section, index }` — removes the task line
  - `{ action: "edit", section, index, text }` — replaces the task text as a plain `- text` line
  - `{ action: "clear", section }` — removes every task line of the section except cards tagged `@loop`, keeps notes and the heading (the `✕` button on Done)
- `GET /api/projects` → `{ projects: [{ name, path, isGlobal }] }` — projects from `~/agent-task-board/`; `global` is always first
- `POST /api/projects` with JSON `{ name }` → `{ name, path }`; an existing project is reused and its `TODO.md` is kept
- `DELETE /api/projects` with JSON `{ name }` → `{ name, deleted: true }`; removes the whole folder, `global` is refused
- `GET /events?project=...` → SSE stream, each message `{ type: "board", board }`; once `MAX_SSE_CLIENTS` (default 64) streams are open the next one gets `503`
- `GET /api/state` → `{ sse, errors: [{ kind, detail }], projects: [{ folder, watcher, clients }] }` — diagnostics for tests and operators; `errors` keeps the last 20 refusals (`http`, `stall`, `watch`), and a watcher that failed reports `watcher: false`
- Errors: `400` invalid input or unknown project, `403` cross-origin or unreadable project, `405` wrong method, `409` stale `rev`, `413` body too large, `415` wrong content type, `503` SSE cap

## Real-time Update Flow

```
OpenCode edits TODO.md
        │
        ▼
fs.watch detects change
        │
        ▼
SSE event sent to browser
        │
        ▼
Task board re-renders instantly
```

## Browser Interface (Concept)

### Layout: Four-column kanban (Backlog / In Progress / Done / Blocked, extra `##` sections appended)
- Each task shows description + priority tag
- Hover reveals three controls, vertically centered: `✎` inline edit (auto-growing textarea shows the whole text; Enter saves, Esc cancels), drag handle (`⠿`), `×` delete (removes the task via `delete` action)
- Click task → cycle its priority tag (`none → @low → @mid → @high → none`); the column keeps its order (auto-sort removed 2026-11-10) — done status still only via `board.py done` or dragging into Done
- Keyboard card control was added on 2026-11-15 and removed the same day: with 20+ cards `Tab` is unusable; the board stays mouse-driven
- Drag task between columns → reorders MD; the card text stays a plain line, no checkbox is ever written; dropping a card back on its own spot is a no-op and must not leave it dimmed
- `+` next to the column counter opens the add form at the top of the column (Enter to add; Esc/blur closes; creates `TODO.md` if missing)
- `⇅` (right of `+`) sorts that column by priority — high → mid → low → untagged
- Done column only: `✕` between `+` and `⇅` clears every completed task after a confirmation dialog — task lines are removed, notes and the `## Done` header stay

### Project tabs (browser-style)
- Tab strip in the header: one tab per open project, folder name as the label, full path in the tooltip; the label is centred in the tab
- Click a tab → switch: board loads, SSE reconnects, `?project=` in the URL follows the active tab
- A failed load (folder gone, server error) is its own state: the folder, the reason and a `Retry` button that re-issues the request; the error notice stays until a load succeeds
- A project tab is closed by unchecking it in the Projects modal; the neighbour becomes active; closing the last tab shows an empty state with "+ Open a project"
- Tabs and the active tab persist in `localStorage` across reloads
- Drag a tab along the strip to change its order: a blue bar marks the landing gap, the border dims the source; the order is saved in `localStorage` only, no request is sent and the active project does not change
- Duplicate folders are not added — the existing tab activates instead

### Projects modal (`+` button)
- Modal dialog lists projects from `~/agent-task-board/`, each with a checkbox; `global` is marked with a badge
- Check a project → its tab opens and activates; uncheck → the tab closes
- Create project opens the same modal shell: name, inline error, Create and Cancel; validation stays on the server
- Delete project is available on a project row after confirmation; `global` cannot be deleted
- `Cancel`, `Close`, `Esc` or a backdrop click closes the modal
- The SSE status dot in the header is hidden while no project is open

### No timers, no auto-labels
- Status is the only tracked state
- Priorities via `@high/@mid/@low` tags (`@medium` legacy still reads as `@mid`)
- Comments/notes not in MVP scope

## Usage Flow

1. User starts server: `node server.js`
2. Opens `http://localhost:3000`
3. Picks projects in the Projects modal (`+`) → each tab opens, `TODO.md` loads
4. As user (or OpenCode) edits `TODO.md`, browser updates via SSE
5. User drags tasks between columns; switches between project tabs
6. Changes write back to `TODO.md`, propagating to anyone viewing the same folder

## Future Considerations (Out of MVP)
- `@agent:name` for assignee tracking
- More tag types (`@blocked-by`, `@depends-on`)
- Export/import of task lists
- Multi-project view
- Mobile responsiveness
