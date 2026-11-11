'use strict';

// Task Board server: reads TODO.md from a folder, serves the kanban UI,
// pushes updates over SSE. No dependencies, Node 18+.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
// The UI is served from loopback only; state-changing calls must come from it.
const ALLOWED_ORIGINS = new Set([
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  `http://[::1]:${PORT}`,
]);
const FILE_NAMES = ['TODO.md', 'todo.md']; // canonical first, todo.md = legacy fallback
const CANONICAL_SECTIONS = ['Backlog', 'In Progress', 'Done', 'Blocked'];
// Task line: "- text". Legacy checkbox ("- [ ] text" / "- [x] text") still
// parses, but state comes from the section alone and any rewrite drops it.
const TASK_RE = /^(\s*-\s+)(?:\[([ xX])\]\s+)?(.*)$/;
const MAX_BODY = 1e6;
// Live SSE ceiling: every connection pins a folder watcher and a socket.
// Overridable so tests can reach the cap without opening dozens of streams.
const MAX_SSE_CLIENTS = Number(process.env.MAX_SSE_CLIENTS) || 64;

// Existing file wins (TODO.md preferred); the default name is used when
// creating a missing file, so new projects get TODO.md.
function resolveFile(folder) {
  for (const name of FILE_NAMES) {
    try {
      if (fs.statSync(path.join(folder, name)).isFile()) return name;
    } catch {}
  }
  return FILE_NAMES[0];
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- TODO.md parsing ----------

function parseTodo(content) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);
  const preamble = [];
  const sections = [];
  let current = null;
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      const name = m[1];
      const want = name.trim().toLowerCase();
      // A repeated heading names the same column: fold its lines into the
      // first occurrence so its tasks stay on the board instead of hiding
      // behind a duplicate section only findSection() would ever see.
      const dup = sections.find((s) => s.name.trim().toLowerCase() === want);
      if (dup) {
        current = dup;
        continue;
      }
      current = { name, lines: [] };
      sections.push(current);
      continue;
    }
    (current ? current.lines : preamble).push(line);
  }
  return { eol, preamble, sections };
}

function tasksOf(section) {
  const tasks = [];
  section.lines.forEach((line, i) => {
    if (TASK_RE.test(line)) tasks.push({ line: i });
  });
  return tasks;
}

function taskText(line) {
  const m = TASK_RE.exec(line);
  return m ? m[3] : '';
}

// Normalize a task line to plain "- text" (drops a legacy checkbox).
function plainTask(line) {
  const m = TASK_RE.exec(line);
  return m ? m[1] + m[3].replace(/\s+$/, '') : line;
}

function extractTags(text) {
  return text.match(/@[\w:-]+/g) || [];
}

// Sections match by name case-insensitively: "Done" and "done" name the same
// column, so every caller (API, skill script, UI) resolves them identically.
function findSection(doc, name) {
  if (typeof name !== 'string') return null;
  const want = name.trim().toLowerCase();
  if (!want) return null;
  return doc.sections.find((s) => s.name.trim().toLowerCase() === want) || null;
}

// Priority cycling on click: none -> @high -> @mid -> @low -> none.
// @medium (legacy) counts as @mid.
const PRIO_RE = /(^|\s)@(high|mid|medium|low)(?=\s|$)/i;

function prioRank(text) {
  const m = PRIO_RE.exec(text);
  if (!m) return 3;
  const t = m[2].toLowerCase();
  if (t === 'high') return 0;
  if (t === 'low') return 2;
  return 1; // mid / medium
}

function cyclePrio(text) {
  const m = PRIO_RE.exec(text);
  let next = 'low'; // smallest first: none -> @low -> @mid -> @high -> none
  if (m) {
    const cur = m[2].toLowerCase();
    next = cur === 'low' ? 'mid' : (cur === 'mid' || cur === 'medium') ? 'high' : '';
  }
  const base = text.replace(PRIO_RE, '$1').replace(/\s+/g, ' ').trim();
  return next ? (base ? base + ' @' + next : '@' + next) : base;
}

// Re-order the section's task lines by priority (stable within a rank).
function sortSectionByPriority(sec) {
  const positions = [];
  sec.lines.forEach((line, i) => { if (TASK_RE.test(line)) positions.push(i); });
  const texts = positions.map((i) => sec.lines[i]);
  const ranks = texts.map((t) => prioRank(taskText(t)));
  const order = texts.map((_, i) => i).sort((a, b) => ranks[a] - ranks[b]);
  order.forEach((src, k) => { sec.lines[positions[k]] = texts[src]; });
}

// Create a missing section, keeping markdown separation tidy.
function addSection(doc, name) {
  const prev = doc.sections[doc.sections.length - 1];
  if (prev && prev.lines.length && prev.lines[prev.lines.length - 1].trim() !== '') {
    prev.lines.push('');
  }
  const sec = { name, lines: [''] };
  doc.sections.push(sec);
  return sec;
}

// Line index at which a task of ordinal `ordinal` should be inserted,
// given the current task list of the section (after any removal).
function insertLineFor(section, ordinal, tasks) {
  if (ordinal < tasks.length) return tasks[ordinal].line;
  if (tasks.length) return tasks[tasks.length - 1].line + 1;
  for (let i = section.lines.length - 1; i >= 0; i--) {
    if (section.lines[i].trim() !== '') return i + 1;
  }
  return 0;
}

function serialize(doc) {
  const out = [...doc.preamble];
  for (const s of doc.sections) {
    out.push('## ' + s.name);
    out.push(...s.lines);
  }
  let text = out.join(doc.eol);
  if (!text.endsWith(doc.eol)) text += doc.eol;
  return text;
}

// Content hash of the file as the client last saw it. A mutation carrying a
// rev that no longer matches means the client acted on a stale board (the
// agent, an editor or another tab wrote in between) and must reload instead.
function revOf(content) {
  return crypto.createHash('sha1').update(content === null ? '' : content).digest('hex');
}

function buildBoard(folder, content) {
  const exists = content !== null;
  const doc = exists ? parseTodo(content) : { eol: '\n', preamble: [], sections: [] };
  return {
    folder,
    exists,
    rev: revOf(content),
    sections: doc.sections.map((s) => ({
      name: s.name,
      tasks: tasksOf(s).map((t, i) => ({
        index: i,
        text: taskText(s.lines[t.line]),
        done: s.name.trim().toLowerCase() === 'done', // state = section
        tags: extractTags(taskText(s.lines[t.line])),
      })),
    })),
  };
}

// Read the board file; null on ENOENT (no file yet), other errors propagate.
function readTodo(folder) {
  try {
    return fs.readFileSync(path.join(folder, resolveFile(folder)), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function readBoard(folder) {
  return buildBoard(folder, readTodo(folder));
}

// ---------- mutations ----------

function requireInt(value, field) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, field + ' must be a non-negative integer');
  return n;
}

function requireSection(doc, name) {
  const sec = typeof name === 'string' ? findSection(doc, name) : null;
  if (!sec) throw new HttpError(400, 'section not found: ' + String(name));
  return sec;
}

// A section name becomes a "## name" heading line; a newline inside it would
// split the file into sections the caller never named.
function requireSectionName(name, field) {
  if (typeof name !== 'string' || !name) throw new HttpError(400, field + ' required');
  if (/[\r\n]/.test(name)) throw new HttpError(400, field + ' must be a single line');
  return name;
}

function applyAction(doc, body) {
  switch (body.action) {
    case 'delete': {
      const sec = requireSection(doc, body.section);
      const tasks = tasksOf(sec);
      const t = tasks[requireInt(body.index, 'index')];
      if (!t) throw new HttpError(400, 'task not found');
      sec.lines.splice(t.line, 1);
      break;
    }
    case 'edit': {
      const sec = requireSection(doc, body.section);
      const tasks = tasksOf(sec);
      const t = tasks[requireInt(body.index, 'index')];
      if (!t) throw new HttpError(400, 'task not found');
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) throw new HttpError(400, 'text required');
      if (text.includes('\n')) throw new HttpError(400, 'text must be a single line');
      const m = TASK_RE.exec(sec.lines[t.line]);
      sec.lines[t.line] = (m ? m[1] : '- ') + text;
      break;
    }
    case 'move': {
      const fromName = body.from && body.from.section;
      const src = requireSection(doc, fromName);
      const srcTasks = tasksOf(src);
      const srcTask = srcTasks[requireInt(body.from && body.from.index, 'from.index')];
      if (!srcTask) throw new HttpError(400, 'task not found');
      const line = src.lines.splice(srcTask.line, 1)[0];

      const toName = requireSectionName(body.to && body.to.section, 'to.section');
      const dst = findSection(doc, toName) || addSection(doc, toName);
      const dstTasks = tasksOf(dst);
      const toOrdinal = requireInt(body.to && body.to.index, 'to.index');
      if (toOrdinal > dstTasks.length) throw new HttpError(400, 'to.index out of range');
      // State follows the column; the line is rewritten plain (no checkbox).
      dst.lines.splice(insertLineFor(dst, toOrdinal, dstTasks), 0, plainTask(line));
      break;
    }
    case 'priority': {
      // cycles the tag only; ordering changes only via the sort button
      const sec = requireSection(doc, body.section);
      const tasks = tasksOf(sec);
      const t = tasks[requireInt(body.index, 'index')];
      if (!t) throw new HttpError(400, 'task not found');
      const m = TASK_RE.exec(sec.lines[t.line]);
      if (!m) throw new HttpError(400, 'task not found');
      sec.lines[t.line] = m[1] + cyclePrio(m[3]);
      break;
    }
    case 'sort': {
      // manual sort button: order the section's tasks by priority rank
      const sec = requireSection(doc, body.section);
      sortSectionByPriority(sec);
      break;
    }
    case 'clear': {
      // clear-all button: drop every task line, keep notes and the section
      const sec = requireSection(doc, body.section);
      const rest = [];
      for (const line of sec.lines) {
        if (TASK_RE.test(line)) continue;
        if (line.trim() === '' && (!rest.length || rest[rest.length - 1].trim() === '')) continue;
        rest.push(line);
      }
      sec.lines = rest.length ? rest : [''];
      break;
    }
    case 'add': {
      const section = requireSectionName(body.section, 'section');
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) throw new HttpError(400, 'text required');
      if (text.includes('\n')) throw new HttpError(400, 'text must be a single line');
      const sec = findSection(doc, section) || addSection(doc, section);
      const tasks = tasksOf(sec);
      sec.lines.splice(insertLineFor(sec, tasks.length, tasks), 0, '- ' + text);
      break;
    }
    default:
      throw new HttpError(400, 'unknown action: ' + String(body.action));
  }
}

// ---------- live state ----------

const states = new Map(); // folder -> { clients:Set, watcher, lastContent, timer }
let sseClients = 0; // live SSE connections across all folders

function folderState(folder) {
  let st = states.get(folder);
  if (!st) {
    st = { clients: new Set(), watcher: null, lastContent: null, timer: null };
    states.set(folder, st);
    startWatch(folder, st);
  }
  return st;
}

// The last listener for a folder left: drop the watcher and the cached
// content so an idle project costs nothing.
function releaseFolder(folder, st) {
  clearTimeout(st.timer);
  if (st.watcher) st.watcher.close();
  states.delete(folder);
}

function startWatch(folder, st) {
  if (!fs.existsSync(folder)) return;
  // A drive root fires on every write on that disk — never watch it.
  if (path.parse(folder).root === folder) return;
  try {
    st.watcher = fs.watch(folder, (_event, filename) => {
      if (filename && !FILE_NAMES.includes(filename.toString())) return;
      clearTimeout(st.timer);
      st.timer = setTimeout(() => notifyIfChanged(folder, st), 80);
    });
    st.watcher.on('error', () => {});
  } catch (err) {
    console.error('watch failed for', folder, err.message);
  }
}

function notifyIfChanged(folder, st) {
  if (states.get(folder) !== st) return; // released while the event was queued
  let content = null;
  try {
    content = readTodo(folder);
  } catch (err) {
    console.error(err.message);
  }
  if (content === st.lastContent) return;
  st.lastContent = content;
  broadcast(st, buildBoard(folder, content));
}

function sendEvent(res, payload) {
  res.write('data: ' + JSON.stringify(payload) + '\n\n');
}

function broadcast(st, board) {
  for (const client of st.clients) sendEvent(client, { type: 'board', board });
}

// Write through a temp file + rename so a concurrent reader never sees a
// half-written file (the temp name is filtered out by the folder watcher).
// On Windows a reader holding the file briefly blocks the swap — retry for a
// moment instead of failing the whole action.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeAtomic(filePath, text) {
  const tmp = filePath + '.tmp' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, text, 'utf8');
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      if ((err.code === 'EPERM' || err.code === 'EACCES') && i < 30) {
        sleepSync(10);
        continue;
      }
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }
}

// Single-threaded, fully synchronous read-modify-write: no interleaving is
// possible inside this process, so no queue is needed. Writers in OTHER
// processes (board.py, an editor) are guarded two ways: the client's rev must
// match the file it rendered, and the file is re-read right before the write
// so a change landing in the window aborts with 409 instead of being
// silently overwritten.
function mutate(folder, body) {
  const filePath = path.join(folder, resolveFile(folder));
  const content = readTodo(folder);
  if (body.rev !== undefined && revOf(content) !== body.rev) {
    throw new HttpError(409, 'stale board');
  }
  const doc = content === null
    ? { eol: os.EOL, preamble: ['# Tasks', ''], sections: CANONICAL_SECTIONS.map((name) => ({ name, lines: [''] })) }
    : parseTodo(content);
  applyAction(doc, body);
  const text = serialize(doc);
  if (readTodo(folder) !== content) throw new HttpError(409, 'stale board');
  writeAtomic(filePath, text);
  // Only attached listeners hold state; without them there is no watcher to
  // refresh and no one to broadcast to.
  const board = buildBoard(folder, text);
  const st = states.get(folder);
  if (st) {
    st.lastContent = text;
    broadcast(st, board);
  }
  return board;
}

// ---------- http ----------

// A UNC path (\\host\share) makes Windows open an outbound SMB connection on
// the first fs call, leaking the user's NTLM hash to that host — reject before
// touching the filesystem. Error messages never echo the resolved path back;
// the detail goes to the server log only.
function assertLocalFolder(p) {
  if (p.startsWith('\\\\')) throw new HttpError(400, 'remote network paths are not allowed');
}

function resolveFolder(raw) {
  if (!raw || typeof raw !== 'string') throw new HttpError(400, 'folder parameter required');
  const folder = path.resolve(raw);
  assertLocalFolder(folder);
  let stat = null;
  try {
    stat = fs.statSync(folder);
  } catch (err) {
    console.error('resolveFolder:', folder, err.code);
    throw new HttpError(400, 'folder not found');
  }
  if (!stat.isDirectory()) throw new HttpError(400, 'not a folder');
  return folder;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

// CSRF guards for mutations: the Origin must be our own page (a foreign site
// posting from the user's browser is refused) and the body must be real JSON
// — application/json forces a CORS preflight a hostile page cannot send
// as a "simple request". Requests without an Origin (curl, tests) pass the
// first check; the server binds to loopback anyway.
function assertMutationRequest(req) {
  const origin = req.headers.origin;
  if (origin !== undefined && !ALLOWED_ORIGINS.has(origin)) {
    throw new HttpError(403, 'cross-origin requests are not allowed');
  }
  const type = req.headers['content-type'] || '';
  if (!type.startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type: application/json required');
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const STATIC = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/todo.css', { file: 'todo.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
]);

function listDrives() {
  if (process.platform !== 'win32') return [];
  const drives = [];
  for (let c = 65; c <= 90; c++) {
    const drive = String.fromCharCode(c) + ':\\';
    try {
      fs.statSync(drive);
      drives.push(drive);
    } catch {}
  }
  return drives;
}

function listFolders(rawPath) {
  const target = rawPath ? path.resolve(rawPath) : os.homedir();
  assertLocalFolder(target);
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (err) {
    console.error('listFolders:', target, err.code);
    throw new HttpError(400, 'folder not found');
  }
  if (!stat.isDirectory()) throw new HttpError(400, 'not a folder');
  let entries;
  try {
    entries = fs.readdirSync(target, { withFileTypes: true });
  } catch (err) {
    console.error('listFolders:', target, err.code);
    throw new HttpError(403, 'cannot read folder (' + err.code + ')');
  }
  const dirs = entries
    .filter((e) => e.isDirectory() || e.isSymbolicLink())
    .map((e) => ({ name: e.name, path: path.join(target, e.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  const parent = path.dirname(target);
  return {
    path: target,
    parent: parent === target ? null : parent,
    home: os.homedir(),
    drives: listDrives(),
    dirs,
  };
}

function createFolder(body) {
  const parent = body.parent ? path.resolve(String(body.parent)) : os.homedir();
  assertLocalFolder(parent);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new HttpError(400, 'folder name required');
  if (name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name)) {
    throw new HttpError(400, 'invalid folder name: ' + name);
  }
  let stat;
  try {
    stat = fs.statSync(parent);
  } catch (err) {
    console.error('createFolder:', parent, err.code);
    throw new HttpError(400, 'parent folder not found');
  }
  if (!stat.isDirectory()) throw new HttpError(400, 'parent is not a folder');
  const target = path.join(parent, name);
  try {
    fs.mkdirSync(target);
  } catch (err) {
    console.error('createFolder:', target, err.code);
    throw new HttpError(
      err.code === 'EEXIST' ? 409 : 400,
      err.code === 'EEXIST' ? 'folder already exists: ' + name : 'cannot create folder (' + err.code + ')');
  }
  return { path: target };
}

function serveStatic(pathname, res) {
  const entry = STATIC.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const buf = fs.readFileSync(path.join(__dirname, entry.file));
  res.writeHead(200, { 'Content-Type': entry.type });
  res.end(buf);
}

function sse(req, res, url) {
  const folder = resolveFolder(url.searchParams.get('folder'));
  if (sseClients >= MAX_SSE_CLIENTS) {
    throw new HttpError(503, 'too many live connections');
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const st = folderState(folder);
  st.clients.add(res);
  sseClients++;
  sendEvent(res, { type: 'board', board: readBoard(folder) });
  req.on('close', () => {
    sseClients--;
    st.clients.delete(res);
    if (st.clients.size === 0) releaseFolder(folder, st);
  });
}

// DNS rebinding: a hostile domain re-resolved to 127.0.0.1 would make these
// requests same-origin in the victim's browser and bypass CORS entirely —
// refuse any Host that is not loopback with this port.
function assertLocalHost(req) {
  const host = (req.headers.host || '').toLowerCase();
  const ok = host === 'localhost:' + PORT ||
    host === '127.0.0.1:' + PORT ||
    host === '[::1]:' + PORT;
  if (!ok) throw new HttpError(400, 'invalid host');
}

const server = http.createServer(async (req, res) => {
  try {
    assertLocalHost(req);
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/events') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      return sse(req, res, url);
    }
    if (url.pathname === '/api/folders') {
      if (req.method === 'GET') {
        return sendJson(res, 200, listFolders(url.searchParams.get('path') || ''));
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        let body;
        try {
          body = JSON.parse((await readBody(req)) || '{}');
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, 'invalid JSON body');
        }
        return sendJson(res, 200, createFolder(body));
      }
      throw new HttpError(405, 'method not allowed');
    }
    if (url.pathname === '/api/board') {
      if (req.method === 'GET') {
        const folder = resolveFolder(url.searchParams.get('folder'));
        return sendJson(res, 200, readBoard(folder));
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        let body;
        try {
          body = JSON.parse((await readBody(req)) || '{}');
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, 'invalid JSON body');
        }
        const folder = resolveFolder(body.folder);
        let board;
        try {
          board = mutate(folder, body);
        } catch (err) {
          if (err instanceof HttpError && err.message === 'stale board') {
            return sendJson(res, 409, { error: 'stale board', board: readBoard(folder) });
          }
          throw err;
        }
        return sendJson(res, 200, board);
      }
      throw new HttpError(405, 'method not allowed');
    }
    // Diagnostic (loopback + Host-checked): live resources, so tests can
    // observe the watcher and connection lifecycle.
    if (url.pathname === '/api/state') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw new HttpError(405, 'method not allowed');
      }
      return sendJson(res, 200, {
        sse: sseClients,
        folders: [...states.entries()].map(([folder, st]) => ({
          folder,
          watcher: !!st.watcher,
          clients: st.clients.size,
        })),
      });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(url.pathname, res);
    throw new HttpError(405, 'method not allowed');
  } catch (err) {
    if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message });
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else res.end();
  }
});

// SSE keep-alive ping.
setInterval(() => {
  for (const st of states.values()) {
    for (const client of st.clients) {
      try {
        client.write(': ping\n\n');
      } catch {}
    }
  }
}, 25000).unref();

// loopback only: the API can read and rewrite files anywhere on disk and has
// no auth, so it must never be reachable from the LAN
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Task Board: http://localhost:${PORT}/?folder=<path-to-project>`);
});
