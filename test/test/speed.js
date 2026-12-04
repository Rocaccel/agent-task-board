'use strict';
// Speed tests: measure board API latency on a generated TODO.md, log the run
// and compare it with the previous one from test/speed.log.
// Self-contained: starts its own server instance on PORT 3013.
// Run: node test/speed.js
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PROJECT = path.join(__dirname, '..', '..');
// Built from the current source into a temp folder: a benchmark against a
// stale binary says nothing about the code under test.
const BINARY = path.join(os.tmpdir(), 'task-board-test',
  process.platform === 'win32' ? 'task-board-cli.exe' : 'task-board');
const PORT = Number(process.env.SPEED_PORT) || 3013;
const LOG = path.join(__dirname, 'speed.log');
const BASE_DIR = path.join(os.homedir(), 'agent-task-board');
const TASK_COUNT = 200;
const COMPARE_FACTOR = 1.5; // current run must not be slower than the last one

let passed = 0;
let failed = 0;
let server = null;
let project = null;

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

function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: 'localhost', port: PORT, path: p, method: method,
      headers: payload
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
        : {},
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* non-JSON body */ }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

function buildBinary() {
  fs.mkdirSync(path.dirname(BINARY), { recursive: true });
  const r = spawnSync('go', ['build', '-o', BINARY, '.'],
    { cwd: PROJECT, encoding: 'utf8' });
  if (r.status !== 0 || !fs.existsSync(BINARY)) {
    process.stderr.write((r.stdout || '') + (r.stderr || ''));
    throw new Error('go build failed');
  }
}

function startServer() {
  server = spawn(BINARY, ['serve'], {
    cwd: PROJECT,
    env: Object.assign({}, process.env, { PORT: String(PORT) }),
    stdio: ['ignore', 'ignore', 'ignore'],
  });
}

async function waitReady() {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    let r = { status: 0 };
    try {
      r = await api('GET', '/api/board?project=global');
    } catch {
      await sleep(100);
      continue;
    }
    if (r.status === 200) return true;
    await sleep(100);
  }
  return false;
}

function boardContent() {
  const lines = ['# Tasks', '', '## Backlog'];
  for (let i = 1; i <= TASK_COUNT; i++) {
    lines.push('- Task ' + i + (i % 3 === 0 ? ' @high' : ''));
  }
  lines.push('', '## In Progress', '- Running @mid', '', '## Done', '- Finished', '');
  return lines.join('\n') + '\n';
}

function todoPath() {
  return path.join(BASE_DIR, project, 'TODO.md');
}

async function measure(name, method, p, body, resetBefore) {
  if (resetBefore) fs.writeFileSync(todoPath(), boardContent(), 'utf8');
  const t0 = performance.now();
  const r = await api(method, p, body);
  const ms = performance.now() - t0;
  return { name, ms, status: r.status };
}

function readLastRun() {
  try {
    const lines = fs.readFileSync(LOG, 'utf8').split('\n')
      .filter((l) => l.trim().length > 0);
    const last = JSON.parse(lines[lines.length - 1]);
    if (!last || !Array.isArray(last.results)) return null;
    return last;
  } catch {
    return null;
  }
}

function writeRunEntry(results) {
  const entry = {
    ts: new Date().toISOString(),
    results: results.map((r) => ({ name: r.name, ms: Math.round(r.ms * 100) / 100 })),
  };
  fs.appendFileSync(LOG, JSON.stringify(entry) + '\n');
}

async function main() {
  buildBinary();
  startServer();
  check('server starts and answers board reads', await waitReady());

  project = 'speed-' + String(Math.floor(Date.now() % 10000000)).padStart(7, '0');
  const created = await api('POST', '/api/projects', { name: project });
  check('speed test project created', created.status === 200,
        created.status + ' ' + JSON.stringify(created.body));
  fs.writeFileSync(todoPath(), boardContent(), 'utf8');

  const board = await api('GET', '/api/board?project=' + encodeURIComponent(project));
  check('generated board with ' + TASK_COUNT + ' tasks reads fine',
        board.status === 200 && board.body.sections[0].tasks.length === TASK_COUNT,
        board.status + ' ' + JSON.stringify(board.body).slice(0, 120));

  const results = [];
  results.push(await measure('get-board reads a ' + TASK_COUNT + ' task board', 'GET',
    '/api/board?project=' + encodeURIComponent(project)));
  results.push(await measure('add task on a ' + TASK_COUNT + ' task board', 'POST',
    '/api/board',
    { project: project, action: 'add', section: 'Backlog', text: 'Speed probe' },
    true));
  results.push(await measure('edit task on a ' + TASK_COUNT + ' task board', 'POST',
    '/api/board',
    { project: project, action: 'edit', section: 'Backlog', index: 0, text: 'Speed probe edited' },
    true));
  results.push(await measure('delete task on a ' + TASK_COUNT + ' task board', 'POST',
    '/api/board',
    { project: project, action: 'delete', section: 'Backlog', index: TASK_COUNT - 1 },
    true));
  results.push(await measure('move task on a ' + TASK_COUNT + ' task board', 'POST',
    '/api/board',
    { project: project, action: 'move',
      from: { section: 'Backlog', index: 0 },
      to: { section: 'In Progress', index: 0 } },
    true));
  results.push(await measure('priority cycle on a ' + TASK_COUNT + ' task board', 'POST',
    '/api/board',
    { project: project, action: 'priority', section: 'Backlog', index: 0 },
    true));
  results.push(await measure('sort board with ' + TASK_COUNT + ' tasks', 'POST',
    '/api/board',
    { project: project, action: 'sort', section: 'Backlog' },
    true));

  const prev = readLastRun();
  writeRunEntry(results);
  for (const r of results) {
    check(r.name, r.status === 200, String(r.status));
    const limit = r.name.startsWith('get-board') ? 500 : 1000;
    check(r.name + ' under the speed limit', r.status === 200 && r.ms < limit,
          r.ms.toFixed(2) + 'ms > ' + limit + 'ms');
    const pr = prev ? prev.results.find((p) => p.name === r.name) : null;
    const regressed = pr ? r.ms > pr.ms * COMPARE_FACTOR : false;
    check(r.name + ' not slower than the last run',
          !regressed,
          r.ms.toFixed(2) + 'ms vs ' + (pr ? pr.ms.toFixed(2) + 'ms' : 'first run'));
  }

  // cleanup
  const del = await api('DELETE', '/api/projects', { name: project });
  check('speed test project removed', del.status === 200, del.status + ' ' + JSON.stringify(del.body));
  if (server) {
    server.kill();
    await sleep(500);
  }
}

main()
  .then(() => {
    console.log('\n%d/%d passed', passed, passed + failed);
    process.exit(failed ? 1 : 0);
  })
  .catch((err) => {
    console.error(err);
    if (server) server.kill();
    console.log('\n%d/%d passed', passed, passed + failed);
    process.exit(1);
  });
