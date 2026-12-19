'use strict';

// Task Board server: reads TODO.md from centralized ~/agent-task-board/,
// serves the kanban UI, pushes updates over SSE. No dependencies, Node 18+.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const {
  HttpError, FILE_NAMES, readTodo, buildBoard, readBoard,
  mutate: libMutate,
} = require('./lib');
const filelog = require('./log');
const autostart = require('./autostart');
const picker = require('./picker');
const shortcut = require('./shortcut');
const update = require('./update');

const VERSION = '0.45.4';

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://localhost:* http://127.0.0.1:* http://[::1]:*; frame-ancestors 'none'";

const MAX_BODY = 1e6;
// Live SSE ceiling: every connection pins a folder watcher and a socket.
// Overridable so tests can reach the cap without opening dozens of streams.
const MAX_SSE_CLIENTS = Number(process.env.MAX_SSE_CLIENTS) || 64;
// Identifies this process instance: the UI waits for a new value after a restart.
const BOOT_ID = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
// A restarted child may start before the old process releases the port.
const RESTART_WAIT_MS = process.env.TB_RESTART_WAIT ? 15000 : 0;

// Config file for user settings: user-local, never in the repo
const CONFIG_DIR = (process.env.TASK_BOARD_CONFIG_DIR || '').trim() ||
  path.join(os.homedir(), '.task-board');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

function readUserConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch {
    return {};
  }
}

const USER_CONFIG = readUserConfig();

// Port: a valid PORT env var wins, then the saved setting, then 3000.
function parsePort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : 0;
}

function parseCliFlags(argv) {
  const flags = { port: 0, dir: '', lan: false, log: false, version: false, autoStart: false };
  const usage = 'usage: node server.js [--port N] [--dir PATH] [--lan] [--log] [--version] [--autoStart]';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? null : arg.slice(eq + 1);
    if (name === '--version') { flags.version = true; continue; }
    if (name === '--lan') { flags.lan = true; continue; }
    if (name === '--log') { flags.log = true; continue; }
    if (name === '--autoStart') { flags.autoStart = true; continue; }
    if (name === '--port' || name === '--dir') {
      const value = inline === null ? argv[++i] : inline;
      if (value === undefined || value === '') {
        console.error(`task-board: ${name} requires a value`);
        console.error(usage);
        process.exit(1);
      }
      if (name === '--port') {
        const port = parsePort(value);
        if (!port) {
          console.error('task-board: --port must be an integer from 1 to 65535');
          console.error(usage);
          process.exit(1);
        }
        flags.port = port;
      } else {
        flags.dir = value;
      }
      continue;
    }
    console.error(`task-board: unknown flag: ${arg}`);
    console.error(usage);
    process.exit(1);
  }
  return flags;
}

const CLI = parseCliFlags(process.argv.slice(2));
if (CLI.version) {
  console.log(VERSION);
  process.exit(0);
}
if (CLI.log) {
  try {
    filelog.open();
  } catch (err) {
    console.error('task-board: cannot open log: ' + (err.code || err.message));
    process.exit(1);
  }
}

if (CLI.autoStart) {
  try {
    autostart.enable();
  } catch (err) {
    console.error('task-board: cannot enable autostart: ' + err.message);
    process.exit(1);
  }
}

const PORT_FROM_ENV = parsePort(process.env.PORT);
const PORT_FROM_CLI = CLI.port;
const PORT_LOCKED = PORT_FROM_ENV > 0 || PORT_FROM_CLI > 0;
const PORT_FROM_CFG = parsePort(USER_CONFIG.port);
const PORT = PORT_FROM_CLI || PORT_FROM_ENV || PORT_FROM_CFG || 3000;
// Port stored in config.json: what the next restart will listen on.
let configuredPort = PORT_FROM_CFG || PORT;

function expandUser(value) {
  return value.includes('%USERPROFILE%')
    ? value.replace(/%USERPROFILE%/gi, os.homedir())
    : value;
}

// Resolve base directory: CLI flag > env var > user config > default
function resolveBaseDir(cfg) {
  const envDir = process.env.TODO_BASE_DIR;
  if (envDir) return path.resolve(envDir);
  if (typeof cfg.baseDir === 'string' && cfg.baseDir.trim()) {
    return path.resolve(expandUser(cfg.baseDir.trim()));
  }
  return path.join(os.homedir(), 'agent-task-board');
}

const BASE_DIR = CLI.dir ? path.resolve(expandUser(CLI.dir)) : resolveBaseDir(USER_CONFIG);
// The API has no password, so network exposure is an explicit opt-in from
// the settings window. Off means loopback only.
const LAN_ACCESS = USER_CONFIG.lanAccess === true || CLI.lan === true;
let autoStartDesired = USER_CONFIG.autoStart === true || CLI.autoStart === true;
let autoStartError = '';
let pickingFolder = false;

// ---------- PIN gate ----------
const PIN_COOKIE = 'tb_pin';
const PIN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PIN_MAX_AGE = PIN_TTL_MS / 1000;
const PIN_MAX_HITS = 5;
const PIN_BLOCK_AFTER = 10;
const PIN_BLOCK_MS = 5 * 60 * 1000;
const pinAttempts = new Map(); // remote address -> { hits, failures, blockedUntil }

// User-visible PIN: "0000" means protection is off.
let currentPin = typeof USER_CONFIG.pin === 'string' && /^\d{4}$/.test(USER_CONFIG.pin.trim())
  ? USER_CONFIG.pin.trim()
  : '0000';
// Session cookie is signed with this secret; it persists on the first save.
let sessionSecret = typeof USER_CONFIG.sessionSecret === 'string' &&
  /^[0-9a-f]{64}$/i.test(USER_CONFIG.sessionSecret)
  ? USER_CONFIG.sessionSecret
  : crypto.randomBytes(32).toString('hex');

const GLOBAL_PROJECT = 'global';
const GLOBAL_PATH = path.join(BASE_DIR, GLOBAL_PROJECT);

// IPv4 addresses this machine has on its network interfaces. Read on each
// call: a laptop changes networks while the server keeps running.
function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push(addr.address);
    }
  }
  return out;
}

// Names a browser may use to reach this board. Loopback always works; with
// LAN access on, this machine's IPv4 addresses and hostname are added too.
// DNS rebinding stays blocked: a hostile domain resolving to a LAN IP still
// sends its own name in Host, and that name is not on the list.
const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
let lanNamesCache = null;
let lanNamesAt = 0;

function allowedHostNames() {
  if (!LAN_ACCESS) return LOOPBACK_NAMES;
  // Addresses change when a laptop joins another network; refresh them now
  // and then instead of on every request.
  const now = Date.now();
  if (lanNamesCache && now - lanNamesAt < 30000) return lanNamesCache;
  const names = new Set(LOOPBACK_NAMES);
  for (const ip of lanAddresses()) names.add(ip);
  const host = os.hostname().toLowerCase();
  if (host) names.add(host);
  lanNamesCache = names;
  lanNamesAt = now;
  return names;
}

function isAllowedHost(host) {
  const value = String(host || '').toLowerCase();
  const cut = value.lastIndexOf(':');
  const name = cut === -1 ? value : value.slice(0, cut);
  const port = cut === -1 ? '' : value.slice(cut + 1);
  return port === String(PORT) && allowedHostNames().has(name);
}

function isAllowedOrigin(origin) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return url.protocol === 'http:' && isAllowedHost(url.host);
}

// ---------- PIN gate helpers ----------

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const cut = part.indexOf('=');
    if (cut === -1) continue;
    if (part.slice(0, cut).trim() === name) return part.slice(cut + 1).trim();
  }
  return '';
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function signPinSession(expires) {
  return crypto.createHmac('sha256', sessionSecret)
    .update('tb-pin:' + currentPin + ':' + expires)
    .digest('base64url');
}

function hasPinSession(req) {
  const raw = readCookie(req.headers.cookie, PIN_COOKIE);
  const cut = raw.lastIndexOf('.');
  if (cut <= 0) return false;
  const expires = Number(raw.slice(0, cut));
  if (!Number.isFinite(expires) || expires <= Date.now()) return false;
  return safeEqual(raw.slice(cut + 1), signPinSession(expires));
}

function isLoopbackRequest(req) {
  const addr = req.socket.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function pinRequired(req) {
  return currentPin !== '0000' && !isLoopbackRequest(req) && !hasPinSession(req);
}

function pinBlocked(ip) {
  const st = pinAttempts.get(ip);
  if (!st) return false;
  const now = Date.now();
  if (st.blockedUntil > now) return true;
  st.hits = st.hits.filter((t) => now - t < PIN_WINDOW_MS);
  return st.hits.length >= PIN_MAX_HITS;
}

function recordPinFailure(ip) {
  let st = pinAttempts.get(ip);
  if (!st) {
    st = { hits: [], failures: 0, blockedUntil: 0 };
    pinAttempts.set(ip, st);
  }
  const now = Date.now();
  st.hits = st.hits.filter((t) => now - t < PIN_WINDOW_MS);
  st.hits.push(now);
  st.failures++;
  if (st.failures >= PIN_BLOCK_AFTER) {
    st.blockedUntil = now + PIN_BLOCK_MS;
    st.failures = 0;
  }
}

async function saveUserConfig(next) {
  await fs.promises.mkdir(CONFIG_DIR, { recursive: true });
  const cfg = readUserConfig();
  await fs.promises.writeFile(
    CONFIG_FILE,
    JSON.stringify({ ...cfg, ...next }, null, 2),
    'utf8',
  );
}

function ensureSessionSecret() {
  if (currentPin === '0000' || USER_CONFIG.sessionSecret) return;
  try {
    saveUserConfig({ sessionSecret });
  } catch (err) {
    logError('config', 'cannot save session secret: ' + (err.code || err.name));
  }
}

function autostartState() {
  let st = { active: false, detail: '' };
  try {
    st = autostart.status();
  } catch (err) {
    autoStartError = err.message;
  }
  return {
    autoStart: autoStartDesired,
    autoStartActive: st.active,
    autoStartDetail: st.detail,
    autoStartError,
  };
}

function applyAutostart(desired) {
  autoStartDesired = desired;
  try {
    if (desired) autostart.enable();
    else autostart.disable();
    autoStartError = '';
  } catch (err) {
    autoStartError = err.message;
    logError('autostart', err.message);
  }
}

// Constants shared with PIN logic.
const PIN_WINDOW_MS = 60 * 1000;

// Self-contained PIN entry page shown to LAN clients without a session.
const PIN_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Task Board — PIN</title>
<style>
  :root { --bg:#0f1115; --panel:#171a21; --border:#2a2f3a; --text:#e6e9ef;
          --muted:#8b93a3; --accent:#4f8cff; --high:#ff6b6b; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center;
         justify-content:center; background:var(--bg); color:var(--text);
         font:14px/1.45 "Segoe UI", system-ui, -apple-ui, sans-serif; }
  main { width:320px; padding:24px; background:var(--panel);
         border:1px solid var(--border); border-radius:10px; }
  h1 { margin:0 0 6px; font-size:18px; }
  p { margin:0 0 16px; color:var(--muted); font-size:13px; }
  input { width:100%; padding:10px 12px; background:var(--bg);
          border:1px solid var(--border); border-radius:6px; color:var(--text);
          font:16px/1 inherit; letter-spacing:6px; text-align:center; }
  input:focus { outline:none; border-color:var(--accent); }
  button { width:100%; margin-top:12px; padding:10px 14px; border:0;
           border-radius:6px; background:var(--accent); color:#fff;
           font:inherit; font-weight:600; cursor:pointer; }
  button:hover { filter:brightness(1.1); }
  #err { margin:12px 0 0; color:var(--high); font-size:12px; }
  #err[hidden] { display:none; }
</style>
</head>
<body>
<main>
  <h1>Task Board</h1>
  <p>Enter the 4-digit PIN set on the server.</p>
  <form id="form">
    <input id="pin" type="password" inputmode="numeric" pattern="[0-9]{4}"
           maxlength="4" autocomplete="off" autofocus aria-label="PIN code">
    <button type="submit">Open board</button>
  </form>
  <p id="err" role="alert" hidden></p>
</main>
<script>
  var form = document.getElementById('form');
  var input = document.getElementById('pin');
  var err = document.getElementById('err');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    err.hidden = true;
    fetch('/api/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: input.value.trim() })
    }).then(function (r) {
      if (r.ok) { location.reload(); return null; }
      return r.json().catch(function () { return {}; });
    }).then(function (data) {
      if (!data) return;
      err.textContent = data.error || 'Wrong PIN';
      err.hidden = false;
      input.select();
    }).catch(function () {
      err.textContent = 'Cannot reach the server';
      err.hidden = false;
    });
  });
</script>
</body>
</html>`;

function sendPinPage(res) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(PIN_PAGE);
}

function isGlobalProject(name) {
  const p = projectPath(name);
  // Windows resolves names case-insensitively: GLOBAL is the global folder.
  // Compare resolved paths so a case variant cannot bypass the guard.
  return path.resolve(p).toLowerCase() === path.resolve(GLOBAL_PATH).toLowerCase();
}

async function lstatOrNull(p) {
  try {
    return await fs.promises.lstat(p);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// Projects are folders under BASE_DIR. A symlink/junction or any other
// non-directory must never resolve outside it: reads and deletes follow links.
async function assertProjectDirectory(p) {
  const st = await lstatOrNull(p);
  if (!st) throw new HttpError(400, 'project not found');
  if (!st.isDirectory() || st.isSymbolicLink()) {
    throw new HttpError(400, 'project is not a regular directory');
  }
  const baseReal = await fs.promises.realpath(BASE_DIR);
  const projectReal = await fs.promises.realpath(p);
  if (path.resolve(projectReal) === path.resolve(baseReal) ||
      !path.resolve(projectReal).startsWith(path.resolve(baseReal) + path.sep)) {
    throw new HttpError(400, 'project outside the projects directory');
  }
}

// Ensure base directory exists
function ensureBaseDir() {
  try {
    fs.mkdirSync(BASE_DIR, { recursive: true });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
}
ensureBaseDir();

// Auto-create the global project at startup
async function ensureGlobalProject() {
  try {
    await fs.promises.stat(path.join(BASE_DIR, GLOBAL_PROJECT));
    return;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  await fs.promises.mkdir(path.join(BASE_DIR, GLOBAL_PROJECT), { recursive: true });
  const todoPath = path.join(BASE_DIR, GLOBAL_PROJECT, FILE_NAMES[0]);
  const canonical = '# Tasks\n\n## Backlog\n\n## In Progress\n\n## Done\n\n## Stash\n';
  await fs.promises.writeFile(todoPath, canonical, 'utf8');
}
const globalReady = ensureGlobalProject();

// ---------- project resolution ----------

function projectPath(name) {
  const safe = String(name || '').trim();
  // Unicode letters and digits (including Cyrillic), dash and underscore.
  // Rejecting instead of stripping keeps the name identical to the folder
  // on disk — stripping broke delete and board reads for Cyrillic projects.
  if (!/^[\p{L}\p{N}_-]+$/u.test(safe)) throw new HttpError(400, 'invalid project name');
  return path.join(BASE_DIR, safe);
}

async function requireProject(name, create = false) {
  const p = projectPath(name);
  const st = await lstatOrNull(p);
  if (!st) {
    if (create) {
      await fs.promises.mkdir(p, { recursive: true });
      // Create canonical TODO.md
      const todoPath = path.join(p, FILE_NAMES[0]);
      const canonical = '# Tasks\n\n## Backlog\n\n## In Progress\n\n## Done\n\n## Stash\n';
      await fs.promises.writeFile(todoPath, canonical, 'utf8');
      return p;
    }
    throw new HttpError(400, 'project not found: ' + name);
  }
  await assertProjectDirectory(p);
  return p;
}

async function listProjects() {
  let entries;
  try {
    entries = await fs.promises.readdir(BASE_DIR, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return { projects: [] };
    console.error('listProjects:', BASE_DIR, err.code);
    throw new HttpError(403, 'cannot read projects directory (' + err.code + ')');
  }
  const projects = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => ({
      name: e.name,
      path: path.join(BASE_DIR, e.name),
      isGlobal: e.name === GLOBAL_PROJECT,
    }))
    .sort((a, b) => {
      // global first, then alphabetical
      if (a.isGlobal) return -1;
      if (b.isGlobal) return 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  return { projects };
}

async function createProject(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new HttpError(400, 'project name required');
  // Validate name: alphanumeric, dash, underscore only
  if (!/^[\p{L}\p{N}_-]+$/u.test(name)) {
    throw new HttpError(400, 'invalid project name: only letters, digits, dash, underscore allowed');
  }
  if (isGlobalProject(name)) {
    throw new HttpError(400, 'reserved project name');
  }
  const p = projectPath(name);
  await fs.promises.mkdir(p, { recursive: true });
  // Create canonical TODO.md. An existing project (folder created by the
  // browser or a test) is fine — keep its board instead of overwriting it.
  const todoPath = path.join(p, FILE_NAMES[0]);
  try {
    await fs.promises.stat(todoPath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      const canonical = '# Tasks\n\n## Backlog\n\n## In Progress\n\n## Done\n\n## Stash\n';
      await fs.promises.writeFile(todoPath, canonical, 'utf8');
    } else throw err;
  }
  return { name, path: p };
}

// Delete a project: removes its folder and TODO.md. The global project
// cannot be deleted. Removes active watcher state if the project was
// open in a tab.
async function deleteProject(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) throw new HttpError(400, 'project name required');
  const p = projectPath(name);
  if (isGlobalProject(name)) {
    throw new HttpError(400, 'cannot delete the global project');
  }
  await assertProjectDirectory(p);
  // Drop watcher state if this project is being watched
  const st = states.get(p);
  if (st) {
    releaseFolder(p, st);
    states.delete(p);
  }
  // Remove the whole project folder in one call. readdir + unlink failed on
  // nested folders and left the project half-deleted on Windows locks.
  await fs.promises.rm(p, { recursive: true, force: true });
  return { name, deleted: true };
}

// ---------- live state ----------

const states = new Map(); // projectPath -> { clients:Set, watcher, lastContent, timer }
let sseClients = 0; // live SSE connections across all folders

// Recent refusals and watcher failures: printed now and kept for /api/state,
// so the diagnostic view shows what the server rejected instead of hiding it.
const errors = [];
const MAX_ERRORS = 20;
function logError(kind, detail) {
  const line = String(detail).replace(/[\r\n]+/g, ' ');
  console.error(kind + ':', line);
  filelog.write(kind + ': ' + line);
  errors.push({ kind, detail: line });
  if (errors.length > MAX_ERRORS) errors.shift();
}
function logHttp(req, err) {
  logError('http', err.status + ' ' + req.method + ' ' + req.url + ' ' + err.message);
}

function folderState(folder) {
  let st = states.get(folder);
  if (!st) {
    st = { clients: new Set(), watcher: null, lastContent: null, timer: null,
           retries: 0, watchRetries: 0, firstEvent: 0 };
    states.set(folder, st);
    startWatch(folder, st);
  }
  return st;
}

// The last listener for a folder left: drop the watcher and the cached
// content so an idle project costs nothing.
function releaseFolder(folder, st) {
  clearTimeout(st.timer);
  st.firstEvent = 0;
  if (st.watcher) st.watcher.close();
  states.delete(folder);
}

// A watcher can die (OS limits, folder replacement). While clients remain,
// re-arm it a few times instead of silently freezing that project's board.
function retryWatch(folder, st, err) {
  st.watcher = null;
  logError('watch', folder + ' ' + (err.code || err.name));
  if (!st.clients.size || st.watchRetries >= 5) return;
  st.watchRetries++;
  const delay = 250 * st.watchRetries;
  clearTimeout(st.timer);
  st.timer = setTimeout(() => {
    if (states.get(folder) === st) startWatch(folder, st);
  }, delay);
}

function startWatch(folder, st) {
  // A drive root fires on every write on that disk — never watch it.
  if (path.parse(folder).root === folder) return;
  try {
    st.watcher = fs.watch(folder, (_event, filename) => {
      if (filename && !FILE_NAMES.includes(filename.toString())) return;
      st.watchRetries = 0;
      const now = Date.now();
      if (!st.firstEvent) st.firstEvent = now;
      // Trailing debounce, but never postpone a burst beyond 250 ms.
      const wait = Math.max(0, Math.min(80, 250 - (now - st.firstEvent)));
      clearTimeout(st.timer);
      st.timer = setTimeout(() => notifyIfChanged(folder, st), wait);
    });
    st.watcher.on('error', (err) => retryWatch(folder, st, err));
  } catch (err) {
    retryWatch(folder, st, err);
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
    filelog.write('notifyIfChanged: ' + err.message);
    if (st.retries < 5) {
      st.retries++;
      st.timer = setTimeout(() => notifyIfChanged(folder, st), 100);
    }
    return;
  }
  st.retries = 0;
  st.firstEvent = 0;
  if (content === st.lastContent) return;
  st.lastContent = content;
  broadcast(st, buildBoard(folder, content));
}

function writeSse(res, text) {
  let ok;
  try {
    ok = res.write(text);
  } catch {
    ok = false;
  }
  if (!ok) {
    // A suspended client must reconnect instead of accumulating full boards.
    try { res.end(); } catch {}
  }
}

function sendEvent(res, payload) {
  writeSse(res, 'data: ' + JSON.stringify(payload) + '\n\n');
}

function broadcast(st, board) {
  for (const client of st.clients) sendEvent(client, { type: 'board', board });
}

// The transaction itself lives in lib.js (covered by unit tests); this
// wrapper only adds the live part — push the new board to attached listeners.
function mutate(folder, body) {
  const { text, board } = libMutate(folder, body);
  // Only attached listeners hold state; without them there is no watcher to
  // refresh and no one to broadcast to.
  const st = states.get(folder);
  if (st) {
    st.lastContent = text;
    broadcast(st, board);
  }
  return board;
}

// ---------- http ----------

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

// CSRF guards for mutations: the Origin must be our own page (a foreign site
// posting from the user's browser is refused) and the body must be real JSON
// — application/json forces a CORS preflight a hostile page cannot send
// as a "simple request". Requests without an Origin (curl, tests) pass the
// first check; the Host guard still limits which names reach the server.
function assertOrigin(req) {
  const origin = req.headers.origin;
  if (origin !== undefined && !isAllowedOrigin(origin)) {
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
          stall = setTimeout(() => {
            logError('stall', 'client stopped sending after the body limit: ' + req.url);
            req.destroy();
          }, 10000).unref();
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
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/favicon.svg', { file: 'favicon.svg', type: 'image/svg+xml' }],
  ['/manifest.webmanifest', { file: 'manifest.webmanifest', type: 'application/manifest+json' }],
  ['/icon-192.png', { file: 'icon-192.png', type: 'image/png' }],
  ['/icon-512.png', { file: 'icon-512.png', type: 'image/png' }],
]);

function serveStatic(pathname, res, req) {
  const entry = STATIC.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }
  const buf = fs.readFileSync(path.join(__dirname, entry.file));
  const etag = '"' + crypto.createHash('sha256').update(buf).digest('hex') + '"';
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, must-revalidate');
  if (req && req.headers['if-none-match'] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': entry.type });
  res.end(buf);
}

async function sse(req, res, url) {
  const projectName = url.searchParams.get('project');
  const folder = await requireProject(projectName);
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
  writeSse(res, ': connected\n\n');
  const st = folderState(folder);
  st.clients.add(res);
  sseClients++;
  let closed = false;
  function cleanup() {
    if (closed) return;
    closed = true;
    sseClients--;
    st.clients.delete(res);
    if (st.clients.size === 0) releaseFolder(folder, st);
  }
  req.on('close', cleanup);
  // Node emits an async error on a destroyed response. Without a handler it
  // crashes the process when a broadcast races with a tab closing.
  res.on('error', cleanup);
  sendEvent(res, { type: 'board', board });
}

// DNS rebinding: a hostile domain re-resolved to 127.0.0.1 or a LAN address
// would make these requests same-origin in the victim's browser and bypass
// CORS entirely — refuse any Host that is not an allowed name with this port.
function assertLocalHost(req) {
  if (!isAllowedHost(req.headers.host)) {
    throw new HttpError(400, 'invalid host');
  }
}

// Start a detached copy of this script. The caller exits right after the
// response, so the child waits for the port instead of failing at startup.
function spawnRestart() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, process.argv.slice(1), {
      cwd: __dirname,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, TB_RESTART_WAIT: '1' },
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve(child);
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CSP);
    assertLocalHost(req);
    const url = new URL(req.url, 'http://localhost');

    // PIN entry page is the only unguarded public door for LAN clients.
    if (url.pathname === '/api/pin') {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      assertMutationRequest(req);
      const body = await readJsonBody(req);
      if (currentPin === '0000') throw new HttpError(400, 'PIN is not set');
      const ip = req.socket.remoteAddress || 'unknown';
      if (pinBlocked(ip)) throw new HttpError(429, 'too many attempts, try again later');
      const given = typeof body.pin === 'string' ? body.pin.trim() : '';
      if (!safeEqual(given, currentPin)) {
        recordPinFailure(ip);
        throw new HttpError(401, 'wrong PIN');
      }
      pinAttempts.delete(ip);
      const expires = Date.now() + PIN_TTL_MS;
      res.setHeader('Set-Cookie',
        PIN_COOKIE + '=' + expires + '.' + signPinSession(expires) +
        '; Path=/; Max-Age=' + PIN_MAX_AGE + '; HttpOnly; SameSite=Lax');
      return sendJson(res, 200, { ok: true });
    }

    // Everything below requires this machine or a signed-in LAN client.
    if (pinRequired(req)) {
      if (req.method === 'GET' &&
          (url.pathname === '/' || url.pathname === '/index.html')) {
        return sendPinPage(res);
      }
      if (req.method === 'GET' && url.pathname === '/favicon.svg') {
        return serveStatic(url.pathname, res, req);
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/')) {
        throw new HttpError(401, 'PIN required');
      }
      if (url.pathname === '/events') {
        throw new HttpError(401, 'PIN required');
      }
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('PIN required');
      return;
    }
    // A foreign page can still fire these GETs (img tags, no-cors fetch):
    // they open a watcher, pin a slot or read paths — same Origin rule.
    if (url.pathname === '/events') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      assertOrigin(req);
      return await sse(req, res, url);
    }
    if (url.pathname === '/api/projects') {
      if (req.method === 'GET') {
        assertOrigin(req);
        return sendJson(res, 200, await listProjects());
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        const body = await readJsonBody(req);
        return sendJson(res, 200, await createProject(body));
      }
      if (req.method === 'DELETE') {
        assertMutationRequest(req);
        const body = await readJsonBody(req);
        return sendJson(res, 200, await deleteProject(body));
      }
      throw new HttpError(405, 'method not allowed');
    }
    if (url.pathname === '/api/board') {
      if (req.method === 'GET') {
        assertOrigin(req);
        const projectName = url.searchParams.get('project');
        const folder = await requireProject(projectName);
        return sendJson(res, 200, readBoard(folder));
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        const body = await readJsonBody(req);
        const projectName = body.project;
        const folder = await requireProject(projectName);
        let board;
        try {
          board = mutate(folder, body);
        } catch (err) {
          // Any 409 here is the rev check failing: match the status, not
          // the wording — rephrasing the message must not lose the board.
          if (err instanceof HttpError && err.status === 409) {
            // the branch answers inline, before the outer catch: log here or
            // the most common refusal never reaches the log or /api/state
            logHttp(req, err);
            return sendJson(res, 409, { error: err.message, board: readBoard(folder) });
          }
          throw err;
        }
        return sendJson(res, 200, board);
      }
      throw new HttpError(405, 'method not allowed');
    }
    // Config API: GET /api/config returns current settings; POST validates
    // and saves them to the user-local config.json.
    if (url.pathname === '/api/config') {
      if (req.method === 'GET') {
        assertOrigin(req);
        return sendJson(res, 200, {
          baseDir: BASE_DIR,
          lanAccess: LAN_ACCESS,
          pin: currentPin,
          port: PORT,
          // With PORT set the env var wins, so the saved value cannot apply.
          savedPort: PORT_LOCKED ? PORT : configuredPort,
          portFromEnv: PORT_FROM_ENV > 0,
          portLocked: PORT_LOCKED,
          version: VERSION,
          ...autostartState(),
          lanUrls: lanAddresses().map((ip) => `http://${ip}:${PORT}/`),
          bootId: BOOT_ID,
          remote: !isLoopbackRequest(req),
        });
      }
      if (req.method === 'POST') {
        assertMutationRequest(req);
        if (!isLoopbackRequest(req)) {
          throw new HttpError(403, 'server settings cannot be changed from a remote device');
        }
        const body = await readJsonBody(req);
        const dir = typeof body.baseDir === 'string' ? body.baseDir.trim() : '';
        if (!dir) throw new HttpError(400, 'baseDir required');
        let lanAccess = LAN_ACCESS;
        if (body.lanAccess !== undefined) {
          if (typeof body.lanAccess !== 'boolean') {
            throw new HttpError(400, 'lanAccess must be true or false');
          }
          lanAccess = body.lanAccess;
        }
        let pin = currentPin;
        if (body.pin !== undefined) {
          if (typeof body.pin !== 'string' || !/^\d{4}$/.test(body.pin.trim())) {
            throw new HttpError(400, 'pin must be 4 digits');
          }
          pin = body.pin.trim();
        }
        const autoStartGiven = body.autoStart !== undefined;
        let autoStart = autoStartDesired;
        if (autoStartGiven) {
          if (typeof body.autoStart !== 'boolean') {
            throw new HttpError(400, 'autoStart must be true or false');
          }
          autoStart = body.autoStart;
        }
        let port = configuredPort;
        if (body.port !== undefined) {
          if (!Number.isInteger(body.port) || body.port < 1 || body.port > 65535) {
            throw new HttpError(400, 'port must be an integer from 1 to 65535');
          }
          port = body.port;
        }
        const absDir = path.resolve(expandUser(dir));
        try {
          const st = await fs.promises.lstat(absDir);
          if (!st.isDirectory()) throw new HttpError(400, 'baseDir must be a directory');
          const probe = path.join(absDir, '.tb-write-test');
          await fs.promises.writeFile(probe, 'x');
          await fs.promises.unlink(probe);
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw new HttpError(400, 'baseDir not found or not writable: ' + err.code);
        }
        // Write user-local config.json (env var still takes precedence on next restart).
        // The PIN applies at once; only the bind address and the folder need a restart.
        const next = {
          baseDir: absDir,
          lanAccess,
          autoStart,
          pin,
          sessionSecret: USER_CONFIG.sessionSecret || sessionSecret,
        };
        if (!PORT_LOCKED) next.port = port;
        await saveUserConfig(next);
        currentPin = pin;
        if (!PORT_LOCKED) configuredPort = port;
        if (autoStartGiven) {
          let st = { active: false };
          try {
            st = autostart.status();
          } catch {
          }
          if (autoStart !== autoStartDesired || autoStart !== st.active) {
            applyAutostart(autoStart);
          }
        }
        const restartRequired = absDir !== BASE_DIR || lanAccess !== LAN_ACCESS ||
          (port !== PORT && !PORT_LOCKED);
        return sendJson(res, 200, {
          baseDir: absDir, lanAccess, pin, port: PORT,
          savedPort: PORT_LOCKED ? PORT : configuredPort,
          portFromEnv: PORT_FROM_ENV > 0, portLocked: PORT_LOCKED,
          version: VERSION, ...autostartState(), restartRequired,
        });
      }
      throw new HttpError(405, 'method not allowed');
    }
    // Restart: spawn a detached copy of this process, then exit. The child
    // retries the port until the old process releases it.
    if (url.pathname === '/api/restart') {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      assertMutationRequest(req);
      if (!isLoopbackRequest(req)) {
        throw new HttpError(403, 'server cannot be restarted from a remote device');
      }
      await readJsonBody(req);
      const child = await spawnRestart();
      res.on('finish', () => setTimeout(() => process.exit(0), 50));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ restarting: true, pid: child.pid }));
      // A client that never finishes reading must not keep the old process up.
      setTimeout(() => process.exit(0), 1000).unref();
      return;
    }

    // Update check: report the latest release without applying it
    if (url.pathname === '/api/update/check') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      const result = await update.checkForUpdate();
      return sendJson(res, 200, result);
    }

    // Update: check and apply self-update via update-kit
    if (url.pathname === '/api/update') {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      assertMutationRequest(req);
      if (!isLoopbackRequest(req)) {
        throw new HttpError(403, 'update is available only on the local machine');
      }
      await readJsonBody(req);
      const result = await update.checkAndApplyUpdate();
      return sendJson(res, 200, result);
    }

    if (url.pathname === '/api/pick-folder') {
      if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
      if (!isLoopbackRequest(req)) {
        throw new HttpError(403, 'folder picker is available only on the local machine');
      }
      if (pickingFolder) throw new HttpError(409, 'folder picker is already open');
      pickingFolder = true;
      try {
        const chosen = await picker.pickFolder();
        return sendJson(res, 200, { path: picker.resolvePicked(chosen) });
      } catch (err) {
        throw new HttpError(500, err.message);
      } finally {
        pickingFolder = false;
      }
    }

    if (url.pathname === '/api/desktop-shortcut') {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      if (!isLoopbackRequest(req)) {
        throw new HttpError(403, 'desktop shortcut is available only on the local machine');
      }
      assertMutationRequest(req);
      await readJsonBody(req);
      const boardUrl = 'http://' + req.headers.host + '/';
      let created;
      try {
        created = await shortcut.createDesktopShortcut(boardUrl);
      } catch (err) {
        throw new HttpError(500, err.message);
      }
      return sendJson(res, 200, { ok: true, path: created });
    }

    if (url.pathname === '/api/logs/clear') {
      if (req.method !== 'POST') throw new HttpError(405, 'method not allowed');
      assertMutationRequest(req);
      if (!isLoopbackRequest(req)) {
        throw new HttpError(403, 'logs can be cleared only on the local machine');
      }
      await readJsonBody(req);
      const cleared = filelog.clear();
      if (cleared.error) throw new HttpError(500, cleared.error.message);
      return sendJson(res, 200, { ok: true, deleted: cleared.deleted });
    }

    // Diagnostic (loopback + Host-checked): live resources, so tests can
    // observe the watcher and connection lifecycle.
    if (url.pathname === '/api/state') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw new HttpError(405, 'method not allowed');
      }
      return sendJson(res, 200, {
        app: 'task-board',
        version: VERSION,
        sse: sseClients,
        errors: errors.slice(),
        projects: [...states.entries()].map(([folder, st]) => ({
          folder,
          watcher: !!st.watcher,
          clients: st.clients.size,
        })),
      });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(url.pathname, res, req);
    throw new HttpError(405, 'method not allowed');
  } catch (err) {
    if (err instanceof HttpError) {
      logHttp(req, err);
      return sendJson(res, err.status, { error: err.message });
    }
    console.error(err);
    filelog.write(err && err.stack ? err.stack : String(err));
    if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
    else res.end();
  }
});

// SSE keep-alive ping.
setInterval(() => {
  for (const st of states.values()) {
    for (const client of st.clients) {
      writeSse(client, ': ping\n\n');
    }
  }
}, 25000).unref();

// Loopback by default: the API can rewrite files in the projects directory and
// has no auth. LAN access is an explicit opt-in and binds all interfaces.
// Wait for the global project: otherwise the first request can arrive before
// its folder exists.
function listen(attempt = 0) {
  const onError = (err) => {
    // A restarted child can reach the port before the old process exits.
    if (err.code === 'EADDRINUSE' && attempt * 100 < RESTART_WAIT_MS) {
      setTimeout(() => listen(attempt + 1), 100);
      return;
    }
    console.error('listen:', err.code || err.message);
    filelog.write('listen: ' + (err.code || err.message));
    process.exit(1);
  };
  server.once('error', onError);
  const host = LAN_ACCESS ? '0.0.0.0' : '127.0.0.1';
  server.listen(PORT, host, () => {
    server.removeListener('error', onError);
    console.log(`Task Board: http://localhost:${PORT}/`);
    filelog.write(`Task Board: http://localhost:${PORT}/`);
    if (LAN_ACCESS) {
      for (const ip of lanAddresses()) {
        console.log(`Task Board (LAN): http://${ip}:${PORT}/`);
        filelog.write(`Task Board (LAN): http://${ip}:${PORT}/`);
      }
    }
  });
}

globalReady
  .catch((err) => logError('startup', 'global project: ' + (err.code || err.name)))
  .then(() => listen());