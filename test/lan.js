'use strict';
// LAN access tests: the server must stay loopback-only by default, open the
// board only after the settings toggle is saved, and keep the DNS-rebinding
// Host guard and the cross-origin guard in both modes.
// Self-contained: temp home + temp projects directory, server on PORT 3013.
// Run: node test/lan.js
const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');

const PROJECT = path.join(__dirname, '..');
const PORT = 3013;

let passed = 0;
let failed = 0;
let skipped = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log('PASS ' + name);
  } else {
    failed++;
    console.log('FAIL ' + name + (detail ? ' | ' + detail : ''));
  }
}

function skip(name, why) {
  skipped++;
  console.log('SKIP ' + name + ' | ' + why);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The machine's first non-loopback IPv4, the same set the server allows.
function lanIp() {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

function request(p, opts) {
  const { method = 'GET', payload, origin, timeout = 5000, host = '127.0.0.1' } = opts || {};
  return new Promise((resolve) => {
    const headers = {};
    let data = null;
    if (payload !== undefined) {
      data = JSON.stringify(payload);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    if (origin) headers.Origin = origin;
    const req = http.request({
      host, port: PORT, path: p, method, headers,
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({
        status: res.statusCode, body, headers: res.headers,
      }));
    });
    req.setTimeout(timeout, () => req.destroy());
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.end(data === null ? undefined : data);
  });
}

// A raw request with an arbitrary Host header, to probe the rebinding guard.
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

async function waitReady(timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const r = await request('/api/config', { timeout: 1000 });
    if (r.status === 200) return true;
    await sleep(200);
  }
  return false;
}

function writeConfig(file, baseDir, lanAccess, pin = '1234') {
  fs.writeFileSync(file, JSON.stringify(
    { baseDir, lanAccess, pin }, null, 2), 'utf8');
}

function startServer(home, base) {
  const env = Object.assign({}, process.env, {
    PORT: String(PORT),
    USERPROFILE: home,
    HOME: home,
    TODO_BASE_DIR: base,
  });
  return spawn('node', ['server.js'], {
    cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
  });
}

async function stopServer(srv) {
  srv.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      srv.kill('SIGKILL');
      resolve();
    }, 10000);
    srv.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-lan-home-'));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-lan-base-'));
  const cfgDir = path.join(home, '.task-board');
  fs.mkdirSync(cfgDir);
  const cfgFile = path.join(cfgDir, 'config.json');

  const ip = lanIp();
  const hostname = os.hostname();

  writeConfig(cfgFile, base, false, '1234');
  let srv = startServer(home, base);
  try {
    if (!await waitReady()) {
      throw new Error('server did not start on port ' + PORT);
    }

    // 1. Default: loopback only
    let r = await request('/api/config');
    let cfg = r.status === 200 ? JSON.parse(r.body) : {};
    check('GET /api/config reports lanAccess off by default',
      r.status === 200 && cfg.lanAccess === false, r.status + ' ' + r.body);
    check('GET /api/config lists candidate LAN addresses',
      r.status === 200 && Array.isArray(cfg.lanUrls), r.status + ' ' + r.body);
    check('loopback Host still accepted',
      await probeHost('localhost:' + PORT) === '200');
    check('foreign Host refused while LAN access is off',
      await probeHost('evil.example:' + PORT) === '400');
    if (ip) {
      check('LAN address refused while LAN access is off',
        await probeHost(ip + ':' + PORT) === '400');
      check('machine name refused while LAN access is off',
        await probeHost(hostname + ':' + PORT) === '400');
    } else {
      skip('LAN address refused while LAN access is off', 'no LAN IPv4');
    }

    // 2. Saving the toggle persists it in the user config
    r = await request('/api/config', {
      method: 'POST', payload: { baseDir: base, lanAccess: 'yes' },
    });
    check('non-boolean lanAccess refused with 400', r.status === 400,
      r.status + ' ' + r.body);
    r = await request('/api/config', {
      method: 'POST', payload: { baseDir: base, lanAccess: true },
    });
    cfg = r.status === 200 ? JSON.parse(r.body) : {};
    check('POST /api/config saves lanAccess',
      r.status === 200 && cfg.lanAccess === true && cfg.restartRequired === true,
      r.status + ' ' + r.body);
    const stored = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    check('lanAccess is written to config.json', stored.lanAccess === true,
      JSON.stringify(stored));
  } finally {
    await stopServer(srv);
  }

  // 3. Restart with the toggle on
  srv = startServer(home, base);
  try {
    if (!await waitReady()) {
      throw new Error('server did not start on port ' + PORT);
    }
    let r = await request('/api/config');
    let cfg = r.status === 200 ? JSON.parse(r.body) : {};
    check('GET /api/config reports lanAccess on after restart',
      r.status === 200 && cfg.lanAccess === true, r.status + ' ' + r.body);
    check('foreign Host still refused with LAN access on',
      await probeHost('evil.example:' + PORT) === '400');
    check('loopback Host accepted with LAN access on',
      await probeHost('localhost:' + PORT) === '200');
    if (ip) {
      check('LAN address accepted with LAN access on',
        await probeHost(ip + ':' + PORT) === '200');
      check('machine name accepted with LAN access on',
        await probeHost(hostname + ':' + PORT) === '200');
      check('LAN address is listed in /api/config',
        cfg.lanUrls.some((u) => u.includes(ip)), JSON.stringify(cfg));
    } else {
      skip('LAN address accepted with LAN access on', 'no LAN IPv4');
    }

    // 4. Cross-origin guard follows the same name list
    r = await request('/api/projects', {
      method: 'POST', payload: { name: 'lan-test' },
    });
    check('test project created', r.status === 200, r.status + ' ' + r.body);
    if (ip) {
      r = await request('/api/board', {
        method: 'POST',
        origin: 'http://' + ip + ':' + PORT,
        payload: {
          project: 'lan-test', action: 'add',
          section: 'Todo', text: 'from LAN',
        },
      });
      check('same-origin LAN page may change the board', r.status === 200,
        r.status + ' ' + r.body);
    }
    r = await request('/api/board', {
      method: 'POST',
      origin: 'https://evil.example',
      payload: {
        project: 'lan-test', action: 'add',
        section: 'Todo', text: 'from web',
      },
    });
    check('foreign Origin still refused with LAN access on', r.status === 403,
      r.status + ' ' + r.body);

    // 5. PIN gate: the entry page must load for a LAN client, and its CSP must
    // allow the one inline script the page runs.
    if (ip) {
      r = await request('/', { host: ip });
      const csp = r.headers['content-security-policy'] || '';
      const script = (r.body.match(/<script>([\s\S]*?)<\/script>/) || [])[1] || '';
      const hash = crypto.createHash('sha256').update(script).digest('base64');
      check('PIN page served to a LAN client',
        r.status === 200 && r.body.includes('Enter the 4-digit PIN'),
        r.status + ' ' + r.body.slice(0, 80));
      check('PIN page CSP allows its own inline script',
        script !== '' && csp.includes("script-src 'self' 'sha256-" + hash + "'"),
        csp);

      const plain = await request('/favicon.svg', { host: ip });
      check('other responses keep the base CSP',
        !(plain.headers['content-security-policy'] || '').includes('sha256-'),
        plain.headers['content-security-policy'] || '');

      r = await request('/api/pin', {
        method: 'POST', host: ip, origin: 'http://' + ip + ':' + PORT,
        payload: { pin: '1234' },
      });
      check('right PIN accepted from a LAN client',
        r.status === 200 && Boolean(r.headers['set-cookie']),
        r.status + ' ' + r.body);

      r = await request('/api/pin', {
        method: 'POST', host: ip, origin: 'http://' + ip + ':' + PORT,
        payload: { pin: '9999' },
      });
      check('wrong PIN refused with 401', r.status === 401,
        r.status + ' ' + r.body);
    } else {
      skip('PIN page served to a LAN client', 'no LAN IPv4');
      skip('PIN page CSP allows its own inline script', 'no LAN IPv4');
      skip('other responses keep the base CSP', 'no LAN IPv4');
      skip('right PIN accepted from a LAN client', 'no LAN IPv4');
      skip('wrong PIN refused with 401', 'no LAN IPv4');
    }
  } finally {
    await stopServer(srv);
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(base, { recursive: true, force: true });
  }

  console.log('\n' + passed + '/' + (passed + failed) + ' passed, ' +
    skipped + ' skipped');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
