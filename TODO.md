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

## Phase 3: OpenCode Integration ⏳
- [ ] Add startup script that reads `todo.md` in project folder
- [ ] Display task stats in chat on project entry
- [ ] Implement "Dream Cycle" periodic sync
- [ ] Match project changes (new files, test results) to tasks
- [ ] Send tentative "seems done?" suggestions
- [ ] Handle user confirmation (y/n)
- [ ] Auto-update `todo.md` on confirmation
- [ ] Skip tasks in the `## Blocked` section (2026-11-09 rule)

## Phase 4: Testing & Refinement ✅
- [x] Test with various `todo.md` formats (canonical, extra sections, CRLF, no preamble, missing file, empty sections)
- [x] Verify SSE reconnection works (test/reconnect.py)
- [x] Test drag & drop in all columns (test/e2e.py, 11 checks)
- [x] Verify priority tag sorting — N/A: order is manual (file order), priorities are display-only
- [x] Check edge cases (missing file, empty sections, bad requests → 400)
- [ ] Optimize parsing performance

## Success Criteria
- [x] Server starts and serves HTML at `localhost:3000`
- [x] `?folder=` parameter loads `todo.md` from specified path
- [x] Changes to `todo.md` propagate to browser in real-time
- [x] Clicking task toggles `[ ]` / `[x]`
- [x] Drag & drop moves tasks between columns and updates MD
- [ ] OpenCode can read stats on project entry
- [ ] OpenCode can suggest "seems done?" with >80% confidence
- [ ] User confirms → MD updates → browser reflects change

## Tests
- `python test/e2e.py` — browser E2E (клик, драг, add, SSE, вкладки, пикер, создание папки), 32 проверки, свой сервер на :3011
- `python test/reconnect.py` — SSE reconnect after server restart, own server on :3010
- `node test/sse.js <folder>` — SSE push on external file change, needs a running server
