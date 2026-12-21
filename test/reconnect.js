'use strict';
// SSE reconnect test: server restart -> EventSource reconnects, board reloads.
// Starts its own server instance on PORT 3010. Needs playwright-core and the
// system Edge, otherwise every check reports SKIP.
// Run: node test/reconnect.js
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PROJECT = path.join(__dirname, '..');
const PORT = 3010;
const FIXTURE = '# Tasks\n\n## Backlog\n- Reconnect probe @low\n';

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

function startServer() {
  const env = Object.assign({}, process.env, { PORT: String(PORT) });
  return spawn('node', ['server.js'], {
    cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
  });
}

function stopServer(srv) {
  if (!srv || srv.exitCode !== null) return Promise.resolve();
  srv.kill();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { srv.kill('SIGKILL'); } catch { /* already gone */ }
      resolve();
    }, 5000);
    srv.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function waitConn(page, want, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const cls = ((await page.locator('#conn').getAttribute('class')) || '')
      .split(/\s+/);
    if (cls.includes('on') === want) return true;
    await sleep(200);
  }
  return false;
}

async function main() {
  const base = path.join(os.homedir(), 'agent-task-board');
  const name = 'reconnect-' + String(Date.now()).slice(-6);
  const folder = path.join(base, name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'TODO.md'), FIXTURE, 'utf8');
  const url = 'http://localhost:' + PORT + '/?project=' + encodeURIComponent(name);

  let srv = startServer();
  await sleep(1000);
  let browser = null;
  try {
    let playwright = null;
    try { playwright = require('playwright-core'); } catch { /* not installed */ }
    if (playwright) {
      try {
        browser = await playwright.chromium.launch({ channel: 'msedge' });
      } catch (e) {
        console.log('msedge unavailable (' + e.message + '), no bundled ' +
          'chromium with playwright-core');
      }
    }
    const why = browser ? null : 'playwright-core or msedge unavailable';
    if (!browser) {
      skip('initial SSE connect', why);
      skip('connection loss detected', why);
      skip('auto-reconnect after restart', why);
      skip('board still interactive after reconnect', why);
      return 0;
    }

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(url);
    await page.waitForSelector('.task');
    check('initial SSE connect', await waitConn(page, true));

    await stopServer(srv);
    check('connection loss detected', await waitConn(page, false));

    srv = startServer();
    await sleep(1000);
    check('auto-reconnect after restart', await waitConn(page, true));

    // board still interactive after reconnect: a click on the card
    // must cycle the priority tag through the restarted server
    const nBefore = await page.locator('.task').count();
    await page.locator('.task').first().click();
    await sleep(1000);
    const after = await page.locator('.task').first().innerText();
    check('board still interactive after reconnect',
      await page.locator('.task').count() === nBefore && after.includes('@mid'),
      after);
    await browser.close();
    browser = null;
    return failed ? 1 : 0;
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopServer(srv);
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

main()
  .then((code) => {
    console.log('\n' + passed + '/' + (passed + failed) + ' passed, ' +
      skipped + ' skipped');
    process.exit(code);
  })
  .catch((err) => {
    console.error(err);
    console.log('\n' + passed + '/' + (passed + failed) + ' passed, ' +
      skipped + ' skipped');
    process.exit(1);
  });
