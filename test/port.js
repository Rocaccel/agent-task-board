'use strict';
// Server port tests: the port saved in config.json must be the one the server
// listens on, a POST to /api/config must validate and persist it, and a restart
// must move the running server to the new port. The UI flow needs a browser:
// it runs only when playwright-core can start the system Edge, otherwise the
// browser checks report SKIP.
// Self-contained: temp home + temp projects directory, no PORT env var.
// Run: node test/port.js
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PROJECT = path.join(__dirname, '..');
const PORT = 3014;
const NEW_PORT = 3015;
const UI_PORT = 3016;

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

function request(port, p, opts) {
  const { method = 'GET', payload, timeout = 5000 } = opts || {};
  return new Promise((resolve) => {
    const headers = {};
    let data = null;
    if (payload !== undefined) {
      data = JSON.stringify(payload);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = http.request({
      host: '127.0.0.1', port, path: p, method, headers,
    }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.setTimeout(timeout, () => req.destroy());
    req.on('error', () => resolve({ status: 0, body: '' }));
    req.end(data === null ? undefined : data);
  });
}

async function waitReady(port, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const r = await request(port, '/api/config', { timeout: 1000 });
    if (r.status === 200) return true;
    await sleep(200);
  }
  return false;
}

async function waitDown(port, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if ((await request(port, '/api/config', { timeout: 1000 })).status === 0) {
      return true;
    }
    await sleep(200);
  }
  return false;
}

function stopServer(srv) {
  if (!srv) return Promise.resolve();
  srv.kill();
  return new Promise((resolve) => {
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

async function launchBrowser(playwright) {
  try {
    return await playwright.chromium.launch({ channel: 'msedge' });
  } catch (e) {
    console.log('SKIP browser flow: msedge unavailable (' + e.message + ')');
    return null;
  }
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-port-home-'));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-port-base-'));
  const cfgDir = path.join(home, '.task-board');
  fs.mkdirSync(cfgDir);
  const cfgFile = path.join(cfgDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify(
    { baseDir: base, lanAccess: false, port: PORT }, null, 2), 'utf8');

  const env = Object.assign({}, process.env, {
    USERPROFILE: home, HOME: home, TODO_BASE_DIR: base,
  });
  delete env.PORT;
  let srv = spawn('node', ['server.js'], {
    cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
  });
  let newPid = null;
  let uiPid = null;
  let browser = null;
  try {
    if (!await waitReady(PORT)) {
      throw new Error('server did not start on port ' + PORT);
    }

    let r = await request(PORT, '/api/config');
    let cfg = r.status === 200 ? JSON.parse(r.body) : {};
    check('server listens on the port saved in config.json',
      r.status === 200 && cfg.port === PORT, r.status + ' ' + r.body);
    check('accepted port is reported as the saved one',
      cfg.savedPort === PORT, JSON.stringify(cfg));
    check('PORT env var is reported as unset',
      cfg.portFromEnv === false, JSON.stringify(cfg));

    for (const bad of [0, 70000, '3016', 3015.5, true]) {
      const br = await request(PORT, '/api/config', {
        method: 'POST', payload: { baseDir: base, port: bad },
      });
      check('invalid port ' + JSON.stringify(bad) + ' refused with 400',
        br.status === 400, br.status + ' ' + br.body);
    }

    r = await request(PORT, '/api/config', {
      method: 'POST', payload: { baseDir: base, port: NEW_PORT },
    });
    const saved = r.status === 200 ? JSON.parse(r.body) : {};
    check('POST /api/config saves the port',
      r.status === 200 && saved.savedPort === NEW_PORT, r.status + ' ' + r.body);
    check('running port is unchanged before restart',
      saved.port === PORT, JSON.stringify(saved));
    check('port change marks a restart as required',
      saved.restartRequired === true, JSON.stringify(saved));
    const stored = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    check('port is written to config.json', stored.port === NEW_PORT,
      JSON.stringify(stored));

    r = await request(PORT, '/api/restart', { method: 'POST', payload: {} });
    const resp = r.status === 200 ? JSON.parse(r.body) : {};
    newPid = resp.pid;
    check('restart accepts the request', r.status === 200, r.status + ' ' + r.body);
    check('old port is released', await waitDown(PORT));
    check('server comes back on the new port', await waitReady(NEW_PORT));

    r = await request(NEW_PORT, '/api/config');
    cfg = r.status === 200 ? JSON.parse(r.body) : {};
    check('server reports the new port after restart',
      r.status === 200 && cfg.port === NEW_PORT, r.status + ' ' + r.body);
    check('saved port survives the restart',
      cfg.savedPort === NEW_PORT, JSON.stringify(cfg));

    // Browser flow: edit the port in the UI, save, restart from the System tab
    // and follow the page to the new port.
    let playwright = null;
    try { playwright = require('playwright-core'); } catch { /* not installed */ }
    if (playwright) browser = await launchBrowser(playwright);
    const why = browser ? null : 'playwright-core or msedge unavailable';
    if (browser) {
      const page = await browser.newPage();
      await page.goto('http://localhost:' + NEW_PORT + '/');
      await page.click('#settings-btn');
      await page.waitForSelector('#settings-tab-system');
      await page.locator('#settings-tab-system').click();
      await page.waitForSelector('#server-port');
      check('port field is editable without PORT env',
        await page.locator('#server-port').isEnabled());
      await page.fill('#server-port', String(UI_PORT));
      check('restart hint follows the typed port',
        (await page.textContent('#port-hint') || '').includes(String(UI_PORT)));

      // One click on Restart must save the typed port and move the server.
      const restartResp = page.waitForResponse(
        (res) => res.url().includes('/api/restart'));
      await page.locator('#settings-restart').click();
      await page.waitForURL('http://localhost:' + UI_PORT + '/**',
        { timeout: 30000 });
      check('browser follows the server to the new port',
        page.url().includes(':' + UI_PORT + '/'), page.url());
      try {
        const body = await (await restartResp).json();
        uiPid = body.pid;
      } catch { /* pid stays unknown; nothing to kill later */ }
      await browser.close();
      browser = null;

      r = await request(UI_PORT, '/api/config');
      cfg = r.status === 200 ? JSON.parse(r.body) : {};
      check('UI restart moved the server to the new port',
        r.status === 200 && cfg.port === UI_PORT, r.status + ' ' + r.body);
      const storedUi = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      check('UI restart saved the typed port', storedUi.port === UI_PORT,
        JSON.stringify(storedUi));
    } else {
      skip('port field is editable without PORT env', why);
      skip('restart hint follows the typed port', why);
      skip('browser follows the server to the new port', why);
      skip('UI restart moved the server to the new port', why);
      skip('UI restart saved the typed port', why);
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(srv);
    if (newPid) {
      try { process.kill(newPid, 'SIGTERM'); } catch { /* already gone */ }
    }
    if (uiPid) {
      try { process.kill(uiPid, 'SIGTERM'); } catch { /* already gone */ }
    }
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
