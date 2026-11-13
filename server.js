'use strict';

// Task Board server: reads TODO.md from a folder, serves the kanban UI,
// pushes updates over SSE. No dependencies, Node 18+.

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  HttpError, FILE_NAMES, CANONICAL_SECTIONS, parseTodo,
  applyAction, serialize, revOf, readTodo, buildBoard, readBoard, todoPath,
} = require('./lib');

const PORT = Number(process.env.PORT) || 3000;
// The UI is served from loopback only; state-changing calls must come from it.
const ALLOWED_ORIGINS = new Set([
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
  `http://[::1]:${PORT}`,
]);
const MAX_BODY = 1e6;
// Live SSE ceiling: every connection pins a folder watcher and a socket.
// Overridable so tests can reach the cap without opening dozens of streams.
const MAX_SSE_CLIENTS = Number(process.env.MAX_SSE_CLIENTS) || 64;

// ---------- live state ----------

const states = new Map(); // folder -> { clients:Set, watcher, lastContent, timer }
let sseClients = 0; // live SSE connections across all folders

function folderState(folder) {
  let st = states.get(folder);
  if (!st) {
    st = { clients: new Set(), watcher: null, lastContent: null, timer: null, retries: 0 };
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
  let content;
  try {
    content = readTodo(folder);
  } catch (err) {
    // A transient lock (rename swap, open handle) is not "file gone":
    // keep the last good board on screen and retry a few times — a
    // permanent failure stops instead of looping.
    console.error('notifyIfChanged:', err.message);
    if (st.retries < 5) {
      st.retries++;
      st.timer = setTimeout(() => notifyIfChanged(folder, st), 100);
    }
    return;
  }
  st.retries = 0;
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
  const filePath = todoPath(folder);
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

// Folder paths and the drive walk must never touch the fs synchronously:
// one slow share would freeze the whole event loop (SSE, API, everything).
// Shared check for every folder parameter: refuse UNC before touching the
// fs, then require an existing directory. `who` labels the log line; the
// messages keep each route's own wording.
async function requireDirectory(target, who,
    notFound = 'folder not found', notDir = 'not a folder') {
  assertLocalFolder(target);
  let stat;
  try {
    stat = await fs.promises.stat(target);
  } catch (err) {
    console.error(who + ':', target, err.code);
    throw new HttpError(400, notFound);
  }
  if (!stat.isDirectory()) throw new HttpError(400, notDir);
  return target;
}

async function resolveFolder(raw) {
  if (!raw || typeof raw !== 'string') throw new HttpError(400, 'folder parameter required');
  return requireDirectory(path.resolve(raw), 'resolveFolder');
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
function assertOrigin(req) {
  const origin = req.headers.origin;
  if (origin !== undefined && !ALLOWED_ORIGINS.has(origin)) {
    throw new HttpError(403, 'cross-origin requests are not allowed');
  }
}

function assertMutationRequest(req) {
  assertOrigin(req);
  const type = req.headers['content-type'] || '';
  if (!type.startsWith('application/json')) {
    throw new HttpError(415, 'Content-Type: application/json required');
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let over = false;
    const chunks = [];
    // Stall guard: a client that tripped the limit and then stopped sending
    // gets cut instead of holding the connection open forever.
    let stall = null;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        if (!over) {
          over = true;
          chunks.length = 0; // discard: the limit exists to bound memory
          stall = setTimeout(() => req.destroy(), 10000).unref();
          reject(new HttpError(413, 'body too large'));
        }
        return;
      }
      if (!over) chunks.push(c);
    });
    req.on('end', () => {
      if (stall) clearTimeout(stall);
      if (!over) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (stall) clearTimeout(stall);
      reject(err);
    });
  });
}

// Read the request body as JSON; empty body is an empty object, anything
// unparseable is a 400 (a pass-through HttpError keeps its own status).
async function readJsonBody(req) {
  try {
    return JSON.parse((await readBody(req)) || '{}');
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'invalid JSON body');
  }
}

const STATIC = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/todo.css', { file: 'todo.css', type: 'text/css; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
]);

// All 26 letters are probed in parallel: a dead mapped drive only delays
// this one promise, the event loop keeps serving other requests.
async function listDrives() {
  if (process.platform !== 'win32') return [];
  const probes = [];
  for (let c = 65; c <= 90; c++) {
    const drive = String.fromCharCode(c) + ':\\';
    probes.push(fs.promises.stat(drive).then(() => drive, () => null));
  }
  return (await Promise.all(probes)).filter(Boolean);
}

async function listFolders(rawPath) {
  const target = rawPath ? path.resolve(rawPath) : os.homedir();
  await requireDirectory(target, 'listFolders');
  let entries;
  try {
    entries = await fs.promises.readdir(target, { withFileTypes: true });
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
    drives: await listDrives(),
    dirs,
  };
}

async function createFolder(body) {
  const parent = body.parent ? path.resolve(String(body.parent)) : os.homedir();
  assertLocalFolder(parent); // before the name checks, as the contract was
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new HttpError(400, 'folder name required');
  if (name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name)) {
    throw new HttpError(400, 'invalid folder name: ' + name);
  }
  await requireDirectory(parent, 'createFolder',
    'parent folder not found', 'parent is not a folder');
  const target = path.join(parent, name);
  try {
    await fs.promises.mkdir(target);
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

async function sse(req, res, url) {
  const folder = await resolveFolder(url.searchParams.get('folder'));
  if (sseClients >= MAX_SSE_CLIENTS) {
    throw new HttpError(503, 'too many live connections');
  }
  // Read before taking a slot: a read error must fail the request outright
  // instead of leaking a cap entry and a folder watcher that only the close
  // handler below would release.
  const board = readBoard(folder);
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
  req.on('close', () => {
    sseClients--;
    st.clients.delete(res);
    if (st.clients.size === 0) releaseFolder(folder, st);
  });
  sendEvent(res, { type: 'board', board });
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
    // A foreign page can still fire these GETs (img tags, no-cors fetch):
    // they open a watcher, pin a slot or read paths — same Origin rule.
    if (url.pathname === '/events') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      assertOrigin(req);
      return await sse(req, res, url);
    }
    if (url.pathname === '/api/folders') {
      if (req.method === 'GET') {
        assertOrigin(req);
        return sendJson(res, 200, await listFolders(url.searchParams.get('path') || ''));
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        const body = await readJsonBody(req);
        return sendJson(res, 200, await createFolder(body));
      }
      throw new HttpError(405, 'method not allowed');
    }
    if (url.pathname === '/api/board') {
      if (req.method === 'GET') {
        assertOrigin(req);
        const folder = await resolveFolder(url.searchParams.get('folder'));
        return sendJson(res, 200, readBoard(folder));
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        const body = await readJsonBody(req);
        const folder = await resolveFolder(body.folder);
        let board;
        try {
          board = mutate(folder, body);
        } catch (err) {
          // Any 409 here is the rev check failing: match the status, not
          // the wording — rephrasing the message must not lose the board.
          if (err instanceof HttpError && err.status === 409) {
            return sendJson(res, 409, { error: err.message, board: readBoard(folder) });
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
