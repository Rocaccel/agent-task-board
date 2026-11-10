# TODO: Task Board Implementation

## Phase 1: Backend (server.js) ✅
- [x] Create Node.js HTTP server
- [x] Implement `fs.watch` on `todo.md` file
- [x] Parse `todo.md` format (4 sections, task lines)
- [x] Implement SSE endpoint (`/events?folder=...`)
- [x] Send initial state on connect
- [x] Send updates on file changes
- [x] Serve static files (index.html, todo.css)

## Phase 2: Frontend (index.html + todo.css) ✅
- [x] Create HTML structure with kanban layout
- [x] Implement SSE client (EventSource)
- [x] Render tasks from parsed MD data
- [x] Drag & Drop between columns
- [x] Toggle task status `[ ]` <-> `[x]` on click
- [x] Priority tag display (`@high/@medium/@low`)
- [x] Folder selector UI
- [x] Task reordering via drag
- [x] Add task from column input (also seeds a missing `todo.md`)
- [x] Browser-style project tabs: switch, close, persistence, `?folder=` follows active tab
- [x] Folder picker modal: subfolder navigation, drive chips, manual path input, dedupe
- [x] Folder creation from the picker (`POST /api/folders`, duplicate → 409)
- [x] SSE status dot hidden while no project is open

## Phase 3: OpenCode Integration ✅ (skill: `task-board`)
- [x] Add startup script that reads `todo.md` in project folder (`scripts/board.py stats`)
- [x] Display task stats in chat on project entry (SKILL.md, Level 1)
- [x] Implement "Dream Cycle" periodic sync (once per session, SKILL.md Level 3)
- [x] Match project changes (new files, test results) to tasks
- [x] Send tentative "seems done?" suggestions (only at >80% confidence)
- [x] Handle user confirmation (y/n) — no confirmation, no edit
- [x] Auto-update `todo.md` on confirmation (`board.py done` → SSE → browser)
- [x] Skip tasks in the `## Blocked` section (2026-11-09 rule) — excluded from stats, matching, suggestions; refusal message explains the rule

## Phase 4: Testing & Refinement ✅
- [x] Test with various `todo.md` formats (canonical, extra sections, CRLF, no preamble, missing file, empty sections)
- [x] Verify SSE reconnection works (test/reconnect.py)
- [x] Test drag & drop in all columns (test/e2e.py, 11 checks)
- [x] Verify priority tag sorting — N/A: order is manual (file order), priorities are display-only
- [x] Check edge cases (missing file, empty sections, bad requests → 400)
- [ ] Optimize parsing performance (не критично: файлы по задачам — десятки строк)

## Success Criteria
- [x] Server starts and serves HTML at `localhost:3000`
- [x] `?folder=` parameter loads `todo.md` from specified path
- [x] Changes to `todo.md` propagate to browser in real-time
- [x] Clicking task toggles `[ ]` / `[x]`
- [x] Drag & drop moves tasks between columns and updates MD
- [x] OpenCode can read stats on project entry (skill `task-board`, `board.py stats`)
- [x] OpenCode can suggest "seems done?" with >80% confidence (SKILL.md Dream Cycle rule)
- [x] User confirms → MD updates → browser reflects change (e2e step 12b)

## Tests
- `python test/e2e.py` — browser E2E (клик, драг, add, SSE, вкладки, пикер, создание папки, интеграция скилла), 35 проверок, свой сервер на :3011
- `python test/reconnect.py` — SSE reconnect after server restart, own server on :3010
- `python test/skill.py` — скилл `task-board` (stats/done/undone, Blocked-правило, CRLF), 26 проверок, без сервера
- `node test/sse.js <folder>` — SSE push on external file change, needs a running server
