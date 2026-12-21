'use strict';
// API contract tests without a browser: request guards, Host/Origin rules,
// project validation messages, input validation and the 409 branch — straight
// over HTTP. Browser flows live in e2e.js.
// Self-contained: starts its own server instance on PORT 3012.
// Run: node test/api.js
const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PROJECT = path.join(__dirname, '..');
const PORT = 3012;

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? ' | ' + detail : ''));
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function call(method, p, opts) {
  const { port = PORT, headers = {}, body = null, timeout = 5000 } = opts || {};
  return new Promise((resolve) => {
    const h = Object.assign({}, headers);
    let data = null;
    if (body !== null) {
      data = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      if (h['Content-Length'] === undefined) h['Content-Length'] = data.length;
    }
    const req = http.request({
      host: '127.0.0.1', port, path: p, method, headers: h,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks),
      }));
    });
    req.setTimeout(timeout, () => req.destroy());
    req.on('error', () => resolve({
      status: 0, headers: {}, body: Buffer.alloc(0),
    }));
    req.end(data === null ? undefined : data);
  });
}

async function callText(method, p, opts) {
  const r = await call(method, p, opts);
  return { status: r.status, headers: r.headers, body: r.body.toString('utf8') };
}

function postRaw(payload, opts) {
  const o = opts || {};
  const headers = { 'Content-Type': o.ctype || 'application/json' };
  if (o.origin) headers.Origin = o.origin;
  return callText('POST', '/api/board', { headers, body: payload });
}

function postConfig(payload, opts) {
  const o = opts || {};
  const headers = { 'Content-Type': o.ctype || 'application/json' };
  if (o.origin) headers.Origin = o.origin;
  return callText('POST', '/api/config', { headers, body: payload });
}

function postRestart(opts) {
  const o = opts || {};
  const headers = { 'Content-Type': o.ctype || 'application/json' };
  if (o.origin) headers.Origin = o.origin;
  return callText('POST', '/api/restart', { headers, body: o.payload || '{}' });
}

async function waitForBoot(oldBoot, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const r = await callText('GET', '/api/config', { timeout: 2000 });
    if (r.status === 200) {
      let data = {};
      try { data = JSON.parse(r.body); } catch { data = {}; }
      if (data.bootId && data.bootId !== oldBoot) return data;
    }
    await sleep(200);
  }
  return null;
}

function deleteProject(name) {
  return callText('DELETE', '/api/projects', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

async function getRaw(p, opts) {
  const o = opts || {};
  const headers = o.origin ? { Origin: o.origin } : {};
  return callText('GET', p, { headers, timeout: o.timeout || 5000 });
}

// An SSE stream read up to its headers; the caller keeps the socket.
function openSse(project) {
  return new Promise((resolve) => {
    let buf = Buffer.alloc(0);
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const s = net.createConnection({ host: '127.0.0.1', port: PORT }, () => {
      s.write('GET /events?project=' + encodeURIComponent(project) +
        ' HTTP/1.1\r\nHost: localhost:' + PORT +
        '\r\nConnection: keep-alive\r\n\r\n');
    });
    s.setTimeout(5000, () => {
      s.destroy();
      done(null);
    });
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c]);
      if (buf.includes('\r\n\r\n')) {
        s.setTimeout(0);
        done(s);
      }
    });
    s.on('error', () => done(null));
    s.on('close', () => done(null));
  });
}

// A raw request with an arbitrary Host header, to forge a rebound domain.
function probeHost(hostHeader, p = '/') {
  return new Promise((resolve) => {
    let head = '';
    const s = net.createConnection({ host: '127.0.0.1', port: PORT }, () => {
      s.write('GET ' + p + ' HTTP/1.1\r\nHost: ' + hostHeader +
        '\r\nConnection: close\r\n\r\n');
    });
    s.setTimeout(5000, () => s.destroy());
    s.on('data', (c) => {
      head += c.toString('latin1');
      if (head.startsWith('HTTP/')) {
        resolve(head.split(' ')[1]);
        s.destroy();
      }
    });
    s.on('error', () => resolve('?'));
    s.on('close', () => { if (!head) resolve('?'); });
  });
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function waitListening(port, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const ok = await new Promise((resolve) => {
      const s = net.createConnection({ host: '127.0.0.1', port });
      s.setTimeout(1000, () => {
        s.destroy();
        resolve(false);
      });
      s.on('connect', () => {
        s.destroy();
        resolve(true);
      });
      s.on('error', () => resolve(false));
    });
    if (ok) return true;
    await sleep(100);
  }
  return false;
}

async function getConfigOn(port) {
  const r = await callText('GET', '/api/config', { port });
  if (r.status !== 200) return { status: r.status, config: {} };
  let config = {};
  try { config = JSON.parse(r.body); } catch { config = {}; }
  return { status: r.status, config };
}

function postConfigOn(port, payload) {
  return callText('POST', '/api/config', {
    port,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

function postLogsClear(port, opts) {
  const o = opts || {};
  const headers = { 'Content-Type': o.ctype || 'application/json' };
  if (o.origin) headers.Origin = o.origin;
  return callText('POST', '/api/logs/clear', { port, headers, body: '{}' });
}

function getLogsClear(port) {
  return callText('GET', '/api/logs/clear', { port });
}

async function rawGet(p, headers) {
  const r = await call('GET', p, { headers: headers || {} });
  return { status: r.status, headers: r.headers, body: r.body };
}

// A request over a raw socket, so Host and method are exact.
function rawCall(method, p, opts) {
  const o = opts || {};
  const host = o.host || 'localhost:' + PORT;
  return new Promise((resolve) => {
    let text = '';
    const s = net.createConnection({ host: '127.0.0.1', port: PORT }, () => {
      let head = method + ' ' + p + ' HTTP/1.1\r\nHost: ' + host +
        '\r\nConnection: close\r\n';
      const data = o.body === undefined || o.body === null
        ? null : Buffer.from(String(o.body), 'utf8');
      if (o.ctype) head += 'Content-Type: ' + o.ctype + '\r\n';
      if (data !== null) head += 'Content-Length: ' + data.length + '\r\n';
      s.write(head + '\r\n');
      if (data !== null) s.write(data);
    });
    s.setTimeout(5000, () => s.destroy());
    s.on('data', (c) => { text += c.toString('utf8'); });
    s.on('end', () => resolve(text.startsWith('HTTP/') ? text.split(' ')[1] : '?'));
    s.on('error', () => resolve('?'));
  });
}

async function flagTests() {
  // CLI flags, the config-directory override and --version, each against a
  // short-lived server that shares nothing with the main instance.
  const src = fs.readFileSync(path.join(PROJECT, 'server.js'), 'utf8');
  const match = src.match(/const VERSION = '([^']+)'/);
  const version = match ? match[1] : '';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-flags-'));
  const env = Object.assign({}, process.env);
  delete env.PORT;
  delete env.TODO_BASE_DIR;
  env.TASK_BOARD_CONFIG_DIR = tmp;
  const procs = [];
  const stopAll = () => {
    for (const proc of procs) {
      try { proc.kill(); } catch { /* already gone */ }
    }
  };
  try {
    const ver = spawnSync('node', ['server.js', '--version'], {
      cwd: PROJECT, env, encoding: 'utf8', timeout: 30000,
    });
    check('--version prints the version and exits',
      ver.status === 0 && ver.stdout.trim() === version && version !== '',
      JSON.stringify([ver.status, ver.stdout, ver.stderr]));

    const bad = spawnSync('node', ['server.js', '--nope'], {
      cwd: PROJECT, env, encoding: 'utf8', timeout: 30000,
    });
    check('an unknown flag is refused',
      bad.status !== 0 && bad.stderr.includes('unknown flag'),
      JSON.stringify([bad.status, bad.stderr]));

    const port = await freePort();
    procs.push(spawn('node', ['server.js', '--port', String(port)], {
      cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
    }));
    const up = await waitListening(port);
    const got = up ? await getConfigOn(port) : { status: 0, config: {} };
    const cfg = got.config;
    check('--port binds that port and reports it locked',
      up && got.status === 200 && cfg.port === port && cfg.savedPort === port
      && cfg.portLocked === true && cfg.portFromEnv === false,
      JSON.stringify([up, got.status, cfg]));
    check('config API reports the running version',
      cfg.version === version, JSON.stringify(cfg));

    const saved = await postConfigOn(port, { baseDir: tmp, port: 65000 });
    let stored = {};
    const cfgFile = path.join(tmp, 'config.json');
    if (fs.existsSync(cfgFile)) {
      stored = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    }
    let savedBody = {};
    try { savedBody = JSON.parse(saved.body); } catch { savedBody = {}; }
    check('--port keeps the saved port out of config.json',
      saved.status === 200 && !('port' in stored)
      && savedBody.savedPort === port && savedBody.portLocked === true,
      JSON.stringify([saved.status, saved.body, stored]));

    const dirPath = path.join(tmp, 'projects');
    fs.mkdirSync(dirPath);
    const dirPort = await freePort();
    procs.push(spawn('node',
      ['server.js', '--dir', dirPath, '--port', String(dirPort)], {
        cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
      }));
    const upDir = await waitListening(dirPort);
    const dirGot = upDir ? await getConfigOn(dirPort) : { status: 0, config: {} };
    check('--dir sets the projects directory',
      upDir && dirGot.status === 200 && dirGot.config.baseDir === dirPath,
      JSON.stringify([upDir, dirGot.status, dirGot.config]));

    const cfgPort = await freePort();
    fs.writeFileSync(cfgFile, JSON.stringify({ port: cfgPort }), 'utf8');
    procs.push(spawn('node', ['server.js'], {
      cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
    }));
    const upCfg = await waitListening(cfgPort);
    const cfgGot = upCfg ? await getConfigOn(cfgPort) : { status: 0, config: {} };
    check('TASK_BOARD_CONFIG_DIR reads that config file',
      upCfg && cfgGot.config.port === cfgPort,
      JSON.stringify([upCfg, cfgPort]));
    fs.rmSync(cfgFile, { force: true });

    const lanPort = await freePort();
    procs.push(spawn('node', ['server.js', '--lan', '--port', String(lanPort)], {
      cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
    }));
    const upLan = await waitListening(lanPort);
    const lanGot = upLan ? await getConfigOn(lanPort) : { status: 0, config: {} };
    check('--lan turns LAN access on',
      upLan && lanGot.status === 200 && lanGot.config.lanAccess === true,
      JSON.stringify([upLan, lanGot.status, lanGot.config]));

    const logDir = path.join(tmp, 'log');
    fs.mkdirSync(logDir, { recursive: true });
    const stale = path.join(logDir, 'stale.log');
    fs.writeFileSync(stale, 'old line\n', 'utf8');
    const logPort = await freePort();
    procs.push(spawn('node', ['server.js', '--log', '--port', String(logPort)], {
      cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
    }));
    const upLog = await waitListening(logPort);
    await sleep(500);
    const texts = fs.readdirSync(logDir)
      .filter((f) => f.endsWith('.log'))
      .map((f) => fs.readFileSync(path.join(logDir, f), 'utf8'));
    check('--log writes the server address into a log file',
      upLog && texts.some((t) => t.includes('http://localhost:' + logPort + '/')),
      JSON.stringify([upLog, texts]));
    check('--log keeps the log in the config directory',
      fs.statSync(logDir).isDirectory(), logDir);

    const cleared = await postLogsClear(logPort);
    let clearedBody = {};
    try { clearedBody = JSON.parse(cleared.body); } catch { clearedBody = {}; }
    const remaining = fs.readdirSync(logDir).filter((f) => f.endsWith('.log'))
      .sort();
    check('clearing logs deletes the old files and keeps the active one',
      cleared.status === 200 && clearedBody.ok === true && clearedBody.deleted === 1
      && !fs.existsSync(stale) && remaining.length === 1,
      JSON.stringify([cleared.status, cleared.body, remaining]));
    check('clearing logs refuses GET', (await getLogsClear(logPort)).status === 405);
    check('clearing logs requires a JSON body',
      (await postLogsClear(logPort, { ctype: 'text/plain' })).status === 415);
    check('clearing logs refuses a foreign origin',
      (await postLogsClear(logPort, { origin: 'https://evil.example' })).status === 403);
  } finally {
    stopAll();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function startServer(env) {
  return spawn('node', ['server.js'], {
    cwd: PROJECT,
    env: Object.assign({}, process.env, env),
    stdio: ['ignore', 'ignore', 'ignore'],
  });
}

async function stopServer(srv) {
  if (!srv) return;
  srv.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { srv.kill('SIGKILL'); } catch { /* already gone */ }
      resolve();
    }, 10000);
    srv.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function main() {
  await flagTests();
  // A unique project name for this test run.
  const projectName = 'api-test-' + String(Date.now()).slice(-6);
  let outsideDir = null;
  let linkPath = null;
  let made = false;
  let extraDir = null;
  let restartPid = null;
  let srv = startServer({ PORT: String(PORT) });
  await sleep(1000);
  try {
    let r = await rawGet('/');
    check('static pages carry the security headers',
      r.status === 200 && r.headers['x-content-type-options'] === 'nosniff'
      && r.headers['x-frame-options'] === 'DENY'
      && (r.headers['content-security-policy'] || '').includes("default-src 'self'"),
      JSON.stringify([r.status, r.headers]));
    const etag = r.headers.etag || '';
    check('static pages carry a quoted sha256 ETag',
      r.status === 200 && etag.startsWith('"') && etag.length === 66, etag);
    const r304 = await rawGet('/', { 'If-None-Match': etag });
    check('a matching If-None-Match answers 304 with the same ETag',
      r304.status === 304 && r304.headers.etag === etag,
      JSON.stringify([r304.status, r304.headers]));
    const r200 = await rawGet('/', { 'If-None-Match': '"stale-tag"' });
    check('a stale If-None-Match answers 200', r200.status === 200, r200.status);
    const rApi = await rawGet('/api/config');
    check('API answers carry the security headers',
      rApi.status === 200 && rApi.headers['x-content-type-options'] === 'nosniff'
      && rApi.headers['x-frame-options'] === 'DENY'
      && (rApi.headers['content-security-policy'] || '').includes("default-src 'self'"),
      JSON.stringify([rApi.status, rApi.headers]));
    const r404 = await rawGet('/no-such-page');
    check('unknown paths carry the security headers too',
      r404.status === 404 && r404.headers['x-content-type-options'] === 'nosniff',
      JSON.stringify([r404.status, r404.headers]));

    const rMan = await rawGet('/manifest.webmanifest');
    let manifest = {};
    if (rMan.status === 200) {
      try { manifest = JSON.parse(rMan.body.toString('utf8')); } catch { manifest = {}; }
    }
    check('PWA manifest is served with its own content type',
      rMan.status === 200 && manifest.name === 'Task Board'
      && manifest.display === 'standalone'
      && (rMan.headers['content-type'] || '').startsWith('application/manifest+json'),
      JSON.stringify([rMan.status, rMan.headers, rMan.body.slice(0, 200).toString()]));
    const icons = manifest.icons || [];
    let iconsOk = icons.length === 2;
    for (const icon of icons) {
      const ri = await rawGet(icon.src || '');
      if (ri.status !== 200 || ri.headers['content-type'] !== 'image/png'
          || ri.body.length === 0) {
        iconsOk = false;
      }
    }
    check('manifest icons are served as PNG', iconsOk, JSON.stringify(icons));
    const rState = await getRaw('/api/state');
    const state = rState.status === 200 ? JSON.parse(rState.body) : {};
    check('state names the app and the version',
      state.app === 'task-board'
      && typeof state.version === 'string' && state.version,
      rState.status + ' ' + rState.body.slice(0, 300));
    const rConf = await getRaw('/api/config');
    check('state version matches the config version',
      rConf.status === 200 && JSON.parse(rConf.body).version === state.version,
      rConf.status + ' ' + rConf.body);

    const rCss = await rawGet('/todo.css');
    check('static routes answer 200 for the stylesheet', rCss.status === 200,
      rCss.status);

    // 0. Create a test project via /api/projects
    r = await getRaw('/api/projects');
    check('GET /api/projects works', r.status === 200, r.status + ' ' + r.body);
    const projects = r.status === 200 ? JSON.parse(r.body) : { projects: [] };
    check('global project exists by default',
      projects.projects.some((p) => p.name === 'global'));
    // Create our test project
    r = await callText('POST', '/api/projects', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: projectName }),
    });
    const created = r.status === 200 ? JSON.parse(r.body) : {};
    check('POST /api/projects creates project',
      r.status === 200 && created.name === projectName && 'path' in created,
      r.status + ' ' + r.body);

    // 1. a newly created project has canonical sections, first mutation adds to it
    r = await getRaw('/api/board?project=' + encodeURIComponent(projectName));
    const first = r.status === 200 ? JSON.parse(r.body) : {};
    check('first read of a new project answers canonical board',
      r.status === 200 && first.exists === true
      && (first.sections || []).length === 4
      && first.sections.every((s) => ['Backlog', 'In Progress', 'Done', 'Stash']
        .includes(s.name))
      && first.sections.every((s) => s.tasks.length === 0),
      r.status + ' ' + r.body);
    r = await postRaw(JSON.stringify({
      project: projectName, action: 'add',
      section: 'Backlog', text: 'First task',
    }));
    const todoPath = created.path ? path.join(created.path, 'TODO.md') : null;
    check('first mutation adds task to TODO.md',
      r.status === 200 && todoPath && fs.existsSync(todoPath)
      && fs.readFileSync(todoPath, 'utf8').includes('- First task'),
      r.status + ' ' + r.body);

    // Creating an existing project is idempotent: same name returns 200
    // and must not overwrite the board the user already has.
    const before = fs.readFileSync(todoPath, 'utf8');
    r = await callText('POST', '/api/projects', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: projectName }),
    });
    check('repeat project creation returns 200', r.status === 200,
      r.status + ' ' + r.body);
    check('repeat creation keeps existing TODO.md',
      fs.readFileSync(todoPath, 'utf8') === before);

    // 2. the 409 branch that answers the client: a stale rev gets the
    //    current board back and never touches the file
    r = await postRaw(JSON.stringify({
      project: projectName, rev: 'stale-rev', action: 'add',
      section: 'Backlog', text: 'Must not appear',
    }));
    const staleBoard = r.status === 409 ? JSON.parse(r.body) : {};
    check('stale rev gets the current board back',
      r.status === 409 && staleBoard.error === 'stale board'
      && staleBoard.board && staleBoard.board.rev,
      r.status + ' ' + r.body);
    check('stale rev leaves the file untouched',
      !fs.readFileSync(todoPath, 'utf8').includes('Must not appear'));

    // 3. unparseable JSON is a 400, not a crash
    r = await postRaw('{"action":', { ctype: 'application/json' });
    check('malformed JSON body refused with 400',
      r.status === 400 && r.body.trim() === '{"error":"invalid JSON body"}',
      r.status + ' ' + r.body);

    // 4. CSRF guards: a foreign Origin and a non-JSON content type are
    //    refused before the router; a well-formed local request passes
    //    the guards and reaches it (unknown action -> 400)
    check('cross-origin POST refused with 403',
      (await postRaw('{"action":"nope"}',
        { origin: 'https://evil.example' })).status === 403);
    // the same rule on reads with effects or path access: a foreign page
    // must not open an SSE stream (watcher + slot), walk folders or pull
    // a board by URL
    check('cross-origin SSE refused with 403',
      (await getRaw('/events?project=' + encodeURIComponent(projectName),
        { origin: 'https://evil.example' })).status === 403);
    // A dropped SSE socket must not take the server down on the next push
    const stream = await openSse(projectName);
    check('local SSE stream opens', stream !== null);
    if (stream) {
      await sleep(100);
      stream.destroy();
      await sleep(200);
    }
    r = await postRaw(JSON.stringify({
      project: projectName, action: 'add',
      section: 'Backlog', text: 'After SSE drop',
    }));
    check('server alive after dropped SSE client', r.status === 200,
      r.status + ' ' + r.body);
    const stateAfterDrop = JSON.parse((await getRaw('/api/state')).body);
    check('dropped SSE slot released', stateAfterDrop.sse === 0,
      JSON.stringify(stateAfterDrop));
    check('cross-origin board read refused with 403',
      (await getRaw('/api/board?project=' + encodeURIComponent(projectName),
        { origin: 'https://evil.example' })).status === 403);
    check('cross-origin projects list refused with 403',
      (await getRaw('/api/projects',
        { origin: 'https://evil.example' })).status === 403);
    check('non-JSON content type refused with 415',
      (await postRaw('{"action":"nope"}', { ctype: 'text/plain' })).status === 415);
    check('well-formed local POST passes the CSRF guards',
      (await postRaw(JSON.stringify({
        project: projectName, action: 'nope',
      }))).status === 400);
    // a body over the limit is refused with 413, and the response still
    // reaches the client (the socket is not cut first)
    check('oversized body refused with 413',
      (await postRaw('{"x": "' + 'y'.repeat(1100000) + '"}')).status === 413);

    // 5. Host must be loopback: a rebound domain cannot read anything
    //    through the API
    check('foreign Host header refused with 400',
      await probeHost('evil.example') === '400');
    check('loopback Host header accepted',
      await probeHost('localhost:' + PORT) === '200');

    // 6. project validation wording is part of the API contract
    r = await getRaw('/api/board?project=nonexistent-project-xyz');
    check('missing project answers project not found',
      r.status === 400 && r.body.toLowerCase().includes('not found'),
      r.status + ' ' + r.body);
    r = await getRaw('/api/board?project=global');
    check('global project works', r.status === 200, r.status + ' ' + r.body);
    // Reserved name
    r = await callText('POST', '/api/projects', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'global' }),
    });
    check("reserved name 'global' refused with 400",
      r.status === 400 && r.body.toLowerCase().includes('reserved'),
      r.status + ' ' + r.body);
    // A case variant resolves to the same folder on Windows: must be refused too
    r = await callText('POST', '/api/projects', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'GLOBAL' }),
    });
    check("reserved name 'GLOBAL' refused with 400",
      r.status === 400 && r.body.toLowerCase().includes('reserved'),
      r.status + ' ' + r.body);
    r = await deleteProject('Global');
    check('global cannot be deleted through a case variant',
      r.status === 400 && r.body.toLowerCase().includes('global'),
      r.status + ' ' + r.body);
    check('global board survives the case-variant delete',
      (await getRaw('/api/board?project=global')).status === 200);
    // Invalid name
    r = await callText('POST', '/api/projects', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'bad@name' }),
    });
    check('invalid project name refused with 400',
      r.status === 400 && r.body.toLowerCase().includes('invalid'),
      r.status + ' ' + r.body);
    for (const hostile of ['..', '../global', 'a/b', '..\\global']) {
      const q = encodeURIComponent(hostile);
      const cg = await getRaw('/api/board?project=' + q);
      check('hostile project name refused on board read: ' + hostile,
        cg.status === 400, cg.status + ' ' + cg.body);
      const cp = await postRaw(JSON.stringify({
        project: hostile, action: 'add', section: 'Backlog', text: 'x',
      }));
      check('hostile project name refused on board write: ' + hostile,
        cp.status === 400, cp.status + ' ' + cp.body);
    }

    // 7. a newline inside a section name would split the file into
    //    headings the caller never named: refused, file untouched
    let fileBefore = fs.readFileSync(todoPath, 'utf8');
    r = await postRaw(JSON.stringify({
      project: projectName, action: 'add',
      section: 'X\n## Injected', text: 'Sneaky task',
    }));
    check('add with newline in section name refused with 400',
      r.status === 400, r.status + ' ' + r.body);
    const fileAfter = fs.readFileSync(todoPath, 'utf8');
    check('newline section name leaves the file untouched',
      !fileAfter.includes('## Injected') && !fileAfter.includes('Sneaky task')
      && fileAfter === fileBefore, fileAfter);
    r = await postRaw(JSON.stringify({
      project: projectName, action: 'move',
      from: { section: 'Backlog', index: 0 },
      to: { section: 'Y\n## Smuggled', index: 0 },
    }));
    check('move into newline section name refused with 400',
      r.status === 400, r.status + ' ' + r.body);

    // 8. every refusal is visible where operators look: /api/state keeps
    //    the recent refusals instead of hiding them (kinds: http, stall,
    //    watch — the last 20 entries)
    let st = JSON.parse((await getRaw('/api/state')).body);
    const kinds = (st.errors || []).map((e) => [e.kind, e.detail || '']);
    check('refusals recorded on /api/state',
      kinds.some(([k]) => k === 'http'),
      JSON.stringify(kinds.slice(-5)));

    // A client that trips the body limit and keeps trickling bytes holds
    // the connection open (an idle one would be reaped by keep-alive
    // first) until the stall timer cuts it — the cut must be recorded too
    const cut = await new Promise((resolve) => {
      let settled = false;
      let hit = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        try { s.destroy(); } catch { /* already gone */ }
        resolve(hit);
      };
      const s = net.createConnection({ host: '127.0.0.1', port: PORT }, () => {
        const head = 'POST /api/board HTTP/1.1\r\nHost: localhost:' + PORT +
          '\r\nContent-Type: application/json\r\nContent-Length: 2000000\r\n\r\n';
        s.write(head + '{"x": "' + 'y'.repeat(1050000));
        s.setTimeout(400);
      });
      s.on('data', () => {});
      // stay busy so keep-alive cannot close first: only the stall timer
      // may end this connection
      s.on('timeout', () => {
        s.write('.');
        s.setTimeout(400);
      });
      s.on('end', () => {
        hit = true;
        finish();
      });
      s.on('error', () => {
        hit = true;
        finish();
      });
      setTimeout(finish, 13000);
    });
    check('trickling client is cut by the stall timer', cut, 'still open');
    st = JSON.parse((await getRaw('/api/state')).body);
    check('stall cut recorded on /api/state',
      (st.errors || []).some((e) => e.kind === 'stall'),
      JSON.stringify((st.errors || []).slice(-3)));

    // A junction/symlink project must never resolve outside the base dir
    const base = path.join(os.homedir(), 'agent-task-board');
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-outside-'));
    fs.writeFileSync(path.join(outsideDir, 'TODO.md'), 'outside marker', 'utf8');
    const linkName = 'link-test-' + String(Date.now()).slice(-6);
    linkPath = path.join(base, linkName);
    made = process.platform === 'win32' && spawnSync('cmd',
      ['/c', 'mklink', '/J', linkPath, outsideDir],
      { encoding: 'utf8' }).status === 0;
    if (made) {
      const list = JSON.parse((await getRaw('/api/projects')).body);
      check('symlink project not listed',
        list.projects.every((p) => p.name !== linkName));
      check('symlink project read refused',
        (await getRaw('/api/board?project=' + linkName)).status === 400);
      check('symlink project delete refused',
        (await deleteProject(linkName)).status === 400);
      check('outside project file survives',
        fs.readFileSync(path.join(outsideDir, 'TODO.md'), 'utf8')
        === 'outside marker');
    } else {
      console.log('SKIP symlink test (junction creation unavailable)');
    }

    // Cyrillic project names: create, read and delete must use the exact
    // same name — stripping non-ASCII used to turn "тест" into an empty
    // or truncated folder path, so delete answered "project not found".
    const ruName = 'тест-' + String(Date.now()).slice(-6);
    const projectRequest = (method, payload) => callText(method, '/api/projects', {
      headers: { 'Content-Type': 'application/json' },
      body: payload === undefined ? null : JSON.stringify(payload),
    });
    r = await projectRequest('POST', { name: ruName });
    check('Cyrillic project created', r.status === 200
      && JSON.parse(r.body).name === ruName, r.status + ' ' + r.body);
    r = await getRaw('/api/board?project=' + encodeURIComponent(ruName));
    check('Cyrillic project board reads', r.status === 200
      && JSON.parse(r.body).exists === true, r.status + ' ' + r.body);
    r = await projectRequest('DELETE', { name: ruName });
    check('Cyrillic project deleted', r.status === 200
      && JSON.parse(r.body).deleted === true, r.status + ' ' + r.body);
    check('Cyrillic project folder gone',
      !fs.existsSync(path.join(base, ruName)));

    // Hidden/system folders should not appear in projects list
    const hiddenDir = path.join(base, '.git');
    fs.mkdirSync(hiddenDir, { recursive: true });
    fs.writeFileSync(path.join(hiddenDir, 'config'), 'dummy', 'utf8');
    r = await getRaw('/api/projects');
    check('hidden folder .git not in projects list',
      r.status === 200 && JSON.parse(r.body).projects
        .every((p) => p.name !== '.git'),
      r.status + ' ' + r.body);
    fs.rmSync(hiddenDir, { recursive: true, force: true });

    // Delete must handle a folder with extra files and nested directories
    const extraName = 'extra-test-' + String(Date.now()).slice(-6);
    r = await projectRequest('POST', { name: extraName });
    extraDir = path.join(base, extraName);
    fs.mkdirSync(extraDir, { recursive: true });
    fs.writeFileSync(path.join(extraDir, 'notes.txt'), 'note', 'utf8');
    fs.mkdirSync(path.join(extraDir, 'nested'));
    fs.writeFileSync(path.join(extraDir, 'nested', 'deep.txt'), 'deep', 'utf8');
    r = await projectRequest('DELETE', { name: extraName });
    check('project with nested files deleted', r.status === 200
      && JSON.parse(r.body).deleted === true, r.status + ' ' + r.body);
    check('project folder with nested files gone', !fs.existsSync(extraDir));

    // 9. Base directory settings: GET returns the resolved base, POST
    //    validates and persists it (user-local config), refuses bad input.
    //    The user's config is saved and restored: a test run must not wipe
    //    the real settings.
    const cfgPath = path.join(os.homedir(), '.task-board', 'config.json');
    const savedCfg = fs.existsSync(cfgPath)
      ? fs.readFileSync(cfgPath, 'utf8') : null;
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-cfg-'));
    try {
      fs.writeFileSync(path.join(cfgDir, 'TODO.md'),
        '# Tasks\n\n## Backlog\n\n## In Progress\n\n## Done\n\n## Stash\n', 'utf8');
      r = await getRaw('/api/config');
      const cfgBody = r.status === 200 ? JSON.parse(r.body) : {};
      check('GET /api/config returns 200 with baseDir',
        r.status === 200 && typeof cfgBody.baseDir === 'string'
        && cfgBody.baseDir !== '', r.status + ' ' + r.body);
      check('GET /api/config reports lanAccess and lanUrls',
        r.status === 200 && typeof cfgBody.lanAccess === 'boolean'
        && Array.isArray(cfgBody.lanUrls), r.status + ' ' + r.body);
      r = await postConfig(JSON.stringify({ baseDir: cfgDir }));
      const savedBody = r.status === 200 ? JSON.parse(r.body) : {};
      check('POST /api/config with valid dir saves',
        r.status === 200 && savedBody.baseDir === cfgDir
        && savedBody.restartRequired === true, r.status + ' ' + r.body);
      check('POST /api/config with empty baseDir refused',
        (await postConfig(JSON.stringify({ baseDir: '' }))).status === 400);
      check('POST /api/config with missing dir refused',
        (await postConfig(JSON.stringify(
          { baseDir: path.join(cfgDir, 'no-such-dir') }))).status === 400);
      check('POST /api/config with file as dir refused',
        (await postConfig(JSON.stringify({ baseDir: __filename }))).status === 400);
      check('POST /api/config with non-boolean lanAccess refused',
        (await postConfig(JSON.stringify(
          { baseDir: cfgDir, lanAccess: 'yes' }))).status === 400);
      check('POST /api/config cross-origin refused',
        (await postConfig(JSON.stringify({ baseDir: cfgDir }),
          { origin: 'https://evil.example' })).status === 403);
    } finally {
      // restore: put the user's settings back exactly as they were
      try {
        if (savedCfg === null) fs.rmSync(cfgPath, { force: true });
        else fs.writeFileSync(cfgPath, savedCfg, 'utf8');
      } catch { /* nothing to restore */ }
      fs.rmSync(cfgDir, { recursive: true, force: true });
    }
    // 10. Restart endpoint: guarded like other mutations, then actually
    //     replaces the process and reports a new bootId.
    check('GET /api/restart refused with 405',
      (await getRaw('/api/restart')).status === 405);
    check('POST /api/restart cross-origin refused',
      (await postRestart({ origin: 'https://evil.example' })).status === 403);
    check('POST /api/restart non-JSON refused',
      (await postRestart({ ctype: 'text/plain' })).status === 415);
    r = await getRaw('/api/config');
    const oldBoot = r.status === 200 ? JSON.parse(r.body).bootId : null;
    check('GET /api/config exposes bootId', Boolean(oldBoot),
      r.status + ' ' + r.body);
    r = await postRestart();
    const restarted = r.status === 200 ? JSON.parse(r.body) : {};
    restartPid = restarted.pid;
    check('POST /api/restart answers restarting and a pid',
      r.status === 200 && restarted.restarting === true
      && Number.isInteger(restartPid), r.status + ' ' + r.body);
    const exited = await Promise.race([
      new Promise((resolve) => srv.on('exit', () => resolve(true))),
      sleep(10000).then(() => false),
    ]);
    check('old server exits after restart', exited, String(exited));
    const fresh = oldBoot ? await waitForBoot(oldBoot) : null;
    check('restarted server comes back with a new bootId', fresh !== null,
      JSON.stringify(fresh));

    console.log('\n' + passed + '/' + (passed + failed) + ' passed');
    return failed ? 1 : 0;
  } finally {
    if (restartPid) {
      try { process.kill(restartPid, 'SIGTERM'); } catch { /* already gone */ }
      await sleep(500);
    }
    await stopServer(srv);
    if (made) spawnSync('cmd', ['/c', 'rmdir', linkPath], { encoding: 'utf8' });
    if (outsideDir) fs.rmSync(outsideDir, { recursive: true, force: true });
    if (extraDir) fs.rmSync(extraDir, { recursive: true, force: true });
    // Cleanup test project dir
    fs.rmSync(path.join(os.homedir(), 'agent-task-board', projectName),
      { recursive: true, force: true });
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
