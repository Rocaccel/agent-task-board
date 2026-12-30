'use strict';
// E2E test for the task board: click cycles priority, drag between columns,
// reorder within a column, add task, clear-all on Done, SSE push, tabs,
// project picker, project creation.
// Self-contained: starts its own server instance on PORT 3011.
// Browser checks need playwright-core and the system Edge; the file lock and
// the skill phase need python.
// Run: node test/e2e.js
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const PROJECT = path.join(__dirname, '..');
const PORT = 3011;
const BASE_URL = 'http://localhost:' + PORT + '/';
// skill script ships in the repo (override with env SKILL_BOARD_PY to test
// the installed copy)
const BOARD_PY = process.env.SKILL_BOARD_PY || path.join(
  __dirname, '..', 'skill', 'task-board', 'scripts', 'board.py');

const CANON = '# Tasks\n\n## Todo\n- Alpha #high\n- Beta #low\n\n'
  + '## In Progress\n- Gamma #mid\n\n## Done\n- Delta\n\n'
  + '## Stash\n- Epsilon #agent:designer\n';

const DRAG_JS = ([srcText, dstSection, frac]) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(srcText));
  if (!src) return 'source task not found: ' + srcText;
  const dst = document.querySelector('.list[data-section="' + dstSection + '"]');
  if (!dst) return 'target list not found: ' + dstSection;
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const r = dst.getBoundingClientRect();
  const y = r.top + r.height * frac;
  dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 10 }));
  dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 10 }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'ok';
};

// Drag a card and drop it back on its own spot (same index): no move is
// posted, so nothing re-renders — the card must still lose its dimming.
const DRAG_SAME_JS = (text) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(text));
  if (!src) return 'source task not found: ' + text;
  const list = src.closest('.list');
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const r = list.getBoundingClientRect();
  list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 1, clientX: r.left + 10 }));
  list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 1, clientX: r.left + 10 }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return src.classList.contains('dragging') ? 'still dimmed' : 'ok';
};

// Drag a project tab onto the start/end edge of another one: the strip
// reorders in localStorage, no request is sent. The edge follows the
// strip axis: left/right halves on top, top/bottom edges in the left rail.
const TAB_DRAG_JS = ([fromName, toName, side]) => {
  const strip = document.getElementById('tab-list');
  const tabs = [...strip.querySelectorAll('.tab')];
  const src = tabs.find((t) => t.textContent.includes(fromName));
  const dst = tabs.find((t) => t.textContent.includes(toName));
  if (!src) return 'source tab not found: ' + fromName;
  if (!dst) return 'target tab not found: ' + toName;
  const dt = new DataTransfer();
  const r = dst.getBoundingClientRect();
  const vertical = document.body.classList.contains('tabs-left');
  const x = vertical ? r.left + r.width / 2
                     : (side === 'before' ? r.left + 4 : r.right - 4);
  const y = vertical ? (side === 'before' ? r.top + 4 : r.bottom - 4)
                     : r.top + r.height / 2;
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  strip.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  strip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'ok';
};

// Drag a card and drop it on another project's tab: the board switches to
// that project and the card moves there.
const CARD_TO_TAB_JS = ([srcText, tabName]) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(srcText));
  if (!src) return 'source task not found: ' + srcText;
  const tab = [...document.querySelectorAll('#tab-list .tab')]
    .find((t) => t.textContent.includes(tabName));
  if (!tab) return 'target tab not found: ' + tabName;
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  tab.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
  tab.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'ok';
};

// Drag a card over a column without dropping it: the board must mark the
// insertion slot with a line, and clear it when the drag ends.
const MARKER_JS = ([srcText, dstSection, frac]) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(srcText));
  if (!src) return 'source task not found: ' + srcText;
  const dst = document.querySelector('.list[data-section="' + dstSection + '"]');
  if (!dst) return 'target list not found: ' + dstSection;
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const r = dst.getBoundingClientRect();
  const y = r.top + r.height * frac;
  dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 10 }));
  const line = document.querySelector('.drop-line');
  if (!line) return 'no marker';
  const info = {
    inTarget: line.parentElement === dst,
    height: Math.round(line.getBoundingClientRect().height),
    at: [...dst.children].indexOf(line),
  };
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  info.goneAfterDragEnd = !document.querySelector('.drop-line');
  return info;
};

// msvcrt byte-range lock via a helper process: Node has no locking API.
const LOCK_PY = `
import msvcrt, sys
f = open(sys.argv[1], 'r+b')
f.seek(0)
msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
print('locked', flush=True)
sys.stdin.readline()
f.seek(0)
msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
f.close()
`;

let passed = 0;
let failed = 0;
const results = [];

function check(name, ok, detail) {
  results.push([name, Boolean(ok)]);
  if (ok) passed++;
  else failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name
    + (detail !== undefined && !ok ? ' | ' + detail : ''));
}

function skip(name, why) {
  results.push([name, null]);
  console.log('SKIP ' + name + ' | ' + why);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Read the board file; retry while an atomic rename swap locks it.
function readTodo(dir) {
  const file = path.join(dir, 'TODO.md');
  for (let i = 0; i < 100; i++) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code !== 'EPERM' && e.code !== 'EBUSY') throw e;
    }
  }
  throw new Error('TODO.md stayed locked for reading');
}

// Write the board file; retry while an atomic rename swap locks it.
function writeTodo(dir, text) {
  const file = path.join(dir, 'TODO.md');
  for (let i = 0; i < 100; i++) {
    try {
      fs.writeFileSync(file, text, 'utf8');
      return;
    } catch (e) {
      if (e.code !== 'EPERM' && e.code !== 'EBUSY') throw e;
    }
  }
  throw new Error('TODO.md stayed locked for writing');
}

function postRaw(payload, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    const headers = { 'Content-Type': o.ctype || 'application/json' };
    if (o.origin) headers.Origin = o.origin;
    const data = String(payload);
    headers['Content-Length'] = Buffer.byteLength(data);
    const req = http.request({
      host: 'localhost', port: PORT, path: '/api/board', method: 'POST', headers,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.setTimeout(5000, () => req.destroy());
    req.on('error', () => resolve(0));
    req.end(data);
  });
}

async function waitFile(dir, marker, timeout = 5000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (readTodo(dir).includes(marker)) return true;
    await sleep(100);
  }
  return false;
}

function sectionText(dir, name) {
  const txt = readTodo(dir);
  if (!txt.includes('## ' + name + '\n')) return '';
  return txt.split('## ' + name + '\n')[1].split('## ')[0];
}

async function waitSection(dir, name, marker, timeout = 4000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (sectionText(dir, name).includes(marker)) return true;
    await sleep(100);
  }
  return false;
}

function sectionLine(dir, section, needle) {
  for (const line of sectionText(dir, section).split('\n')) {
    if (line.includes(needle)) return line.trim();
  }
  return '';
}

async function waitLine(dir, section, needle, expected, timeout = 4000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (sectionLine(dir, section, needle).startsWith(expected)) return true;
    await sleep(100);
  }
  return false;
}

// GET /api/state — live watchers and SSE connections of the server.
function apiState(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: 'localhost', port, path: '/api/state' }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

// An SSE stream: resolves once its first board event arrives.
function sseOpen(port, project) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      host: 'localhost', port,
      path: '/events?project=' + encodeURIComponent(project),
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(Object.assign(new Error('SSE refused'), {
          status: res.statusCode,
        }));
        return;
      }
      let buf = '';
      const onData = (c) => {
        buf += c.toString('utf8');
        if (buf.includes('data:')) {
          res.removeListener('data', onData);
          res.on('data', () => {});
          resolve(res);
        }
      };
      res.on('data', onData);
      res.on('end', () => reject(new Error('SSE stream closed')));
    });
    req.on('error', reject);
  });
}

async function dragTabsResize(page, delta) {
  const box = await page.locator('#tabs-resize').boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + 100;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + delta, cy);
  await page.mouse.up();
}

async function waitBodyPaddingLeft(page, expected, timeout = 3000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await page.evaluate(
      () => getComputedStyle(document.body).paddingLeft);
    if (value === expected) return true;
    await sleep(50);
  }
  return false;
}

async function waitHidden(page, selector, timeout = 2000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const hidden = await page.evaluate(
      (s) => {
        const el = document.querySelector(s);
        return !!el && getComputedStyle(el).visibility === 'hidden';
      },
      selector);
    if (hidden) return true;
    await sleep(50);
  }
  return false;
}

function createTestProject(baseDir, name, content) {
  const dir = path.join(baseDir, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'TODO.md'),
    content === undefined ? CANON : content, 'utf8');
  return dir;
}

// A python helper holding a byte-range lock on byte 0 of the file.
function lockByte(file) {
  return new Promise((resolve, reject) => {
    const py = spawn('python', ['-c', LOCK_PY, file], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error('lock timeout')), 5000);
    py.stdout.on('data', (c) => {
      out += c.toString();
      if (out.includes('locked')) {
        clearTimeout(timer);
        resolve(py);
      }
    });
    py.stderr.on('data', (c) => { err += c.toString(); });
    py.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    py.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('lock helper exited ' + code + ': ' + err));
    });
  });
}

async function unlockByte(py) {
  py.stdin.write('\n');
  py.stdin.end();
  await new Promise((resolve) => py.on('exit', resolve));
}

async function main() {
  const baseDir = path.join(os.homedir(), 'agent-task-board');
  fs.mkdirSync(baseDir, { recursive: true });

  const testSuffix = String(Date.now()).slice(-6);
  const project1Name = 'e2e-main-' + testSuffix;
  const project2Name = 'e2e-sub-' + testSuffix;

  const project1Dir = createTestProject(baseDir, project1Name);
  const project2Dir = createTestProject(baseDir, project2Name,
    '# Tasks\n\n## Todo\n- Sub task #mid\n\n'
    + '## done\n- Finished earlier #low\n\n'
    + '## Todo\n- Also in todo #high\n');

  // clean leftovers of previous runs
  for (const leftover of ['created-in-test', 'watchtarget', 'brokentarget']) {
    fs.rmSync(path.join(baseDir, leftover), { recursive: true, force: true });
  }

  const env = Object.assign({}, process.env, {
    PORT: String(PORT), MAX_SSE_CLIENTS: '5',
  });
  const srv = spawn('node', ['server.js'], {
    cwd: PROJECT, env, stdio: ['ignore', 'ignore', 'ignore'],
  });
  await sleep(1000);
  let browser = null;
  let createdName = '';
  try {
    let playwright = null;
    try { playwright = require('playwright-core'); } catch { /* not installed */ }
    if (playwright) {
      try {
        browser = await playwright.chromium.launch({ channel: 'msedge' });
      } catch (e) {
        console.log('msedge unavailable (' + e.message + '), no bundled '
          + 'chromium with playwright-core');
      }
    }
    if (!browser) {
      console.log('FAIL browser checks need playwright-core and the system Edge');
      return 1;
    }

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(BASE_URL + '?project=' + encodeURIComponent(project1Name));
    await page.waitForSelector('.task');

    const manifestHref = await page.locator('link[rel="manifest"]')
      .getAttribute('href');
    check('page links the PWA manifest',
      manifestHref === '/manifest.webmanifest', manifestHref);
    const themeColor = await page.locator('meta[name="theme-color"]')
      .getAttribute('content');
    check('page sets the theme color', themeColor === '#171a21', themeColor);

    // 1. click cycles the priority tag smallest -> largest and wraps;
    //    no auto-sort any more
    //    (Alpha #high -> none -> #low -> #mid -> #high -> none)
    //    pause after each update: the board swallows card clicks for
    //    250 ms after a mutation (double-click protection)
    await page.locator('.task', { hasText: 'Alpha' }).first().click();
    check('click cycles #high -> none',
      await waitLine(project1Dir, 'Todo', 'Alpha', '- Alpha'),
      sectionLine(project1Dir, 'Todo', 'Alpha'));
    await sleep(300);
    await page.locator('.task', { hasText: 'Alpha' }).first().click();
    check('click cycles none -> #low',
      await waitLine(project1Dir, 'Todo', 'Alpha', '- Alpha #low'),
      sectionLine(project1Dir, 'Todo', 'Alpha'));
    await sleep(300);
    await page.locator('.task', { hasText: 'Alpha' }).first().click();
    check('click cycles #low -> #mid',
      await waitLine(project1Dir, 'Todo', 'Alpha', '- Alpha #mid'),
      sectionLine(project1Dir, 'Todo', 'Alpha'));
    await sleep(300);
    await page.locator('.task', { hasText: 'Alpha' }).first().click();
    check('click cycles #mid -> #high',
      await waitLine(project1Dir, 'Todo', 'Alpha', '- Alpha #high'),
      sectionLine(project1Dir, 'Todo', 'Alpha'));
    await sleep(300);
    await page.locator('.task', { hasText: 'Alpha' }).first().click();
    const cycledBack = await waitLine(project1Dir, 'Todo', 'Alpha', '- Alpha');
    const txt = readTodo(project1Dir);
    const todoCol = sectionText(project1Dir, 'Todo');
    const alphaLine = todoCol.split('\n').find((l) => l.includes('Alpha')) || '';
    check('full cycle returns to none, no checkbox anywhere',
      cycledBack && !txt.includes('[x]') && !txt.includes('[ ]'), alphaLine);
    check('no auto-sort: column order stays as-is',
      todoCol.indexOf('Alpha') < todoCol.indexOf('Beta'), todoCol);

    // 1b. dragging a card over a column marks the insertion slot with
    //     a line, and the mark goes away when the drag ends
    const mark = await page.evaluate(MARKER_JS, ['Alpha', 'In Progress', 0.99]);
    check('dragging a card over a column shows the insertion marker',
      Boolean(mark) && typeof mark === 'object' && mark.height >= 1,
      JSON.stringify(mark));
    check('insertion marker sits inside the target column',
      Boolean(mark) && typeof mark === 'object' && mark.inTarget,
      JSON.stringify(mark));
    check('insertion marker disappears when the drag ends',
      Boolean(mark) && typeof mark === 'object' && mark.goneAfterDragEnd,
      JSON.stringify(mark));

    // 2. manual sort button sits right of + and re-orders the column;
    //    the counter sits next to the section name now
    const head = await page.evaluate(
      () => [...document.querySelectorAll(
        '.col[data-section="Todo"] .h2-right > *')]
        .map((e) => e.className));
    check('sort button sits right of +',
      JSON.stringify(head) === JSON.stringify(['add-btn', 'sort-btn']),
      JSON.stringify(head));
    check('counter sits next to the section name',
      await page.locator('.col[data-section="Todo"] .h2-left .count')
        .count() === 1);
    await page.locator('.sort-btn[data-section="Todo"]').click();
    await sleep(600);
    const todoSorted = sectionText(project1Dir, 'Todo');
    check('sort button re-orders the column by priority',
      todoSorted.indexOf('Beta') < todoSorted.indexOf('Alpha'), todoSorted);

    // 3. dropping a card back on its own spot is a no-op: without a
    //     re-render the card must not stay dimmed as if still dragged
    const sameRes = await page.evaluate(DRAG_SAME_JS, 'Beta');
    check('same-spot drop leaves the card undimmed', sameRes === 'ok', sameRes);

    // 4. clear button on Done sits between + and ⇅; nowhere else
    const headDone = await page.evaluate(
      () => [...document.querySelectorAll(
        '.col[data-section="Done"] .h2-right > *')]
        .map((e) => e.className));
    check('clear button sits between ⇅ on Done (no + button)',
      JSON.stringify(headDone) === JSON.stringify(['clear-btn', 'sort-btn']),
      JSON.stringify(headDone));
    check('Done counter sits next to the section name',
      await page.locator('.col[data-section="Done"] .h2-left .count')
        .count() === 1);
    check('clear button only on Done',
      await page.locator('.col[data-section="Todo"] .clear-btn').count() === 0);
    check('+ button only on Todo',
      await page.locator('.col[data-section="In Progress"] .add-btn').count() === 0
      && await page.locator('.col[data-section="Done"] .add-btn').count() === 0);

    // 5. the confirm modal cancels the clear; accepting empties Done,
    //     the section header must stay for later moves into Done
    await page.locator('.clear-btn[data-section="Done"]').click();
    await page.waitForSelector('#confirm-modal', { state: 'visible' });
    check('dismissed confirm keeps completed tasks',
      sectionText(project1Dir, 'Done').includes('Delta'),
      sectionText(project1Dir, 'Done'));
    await page.click('#confirm-cancel');
    await page.waitForSelector('#confirm-modal', { state: 'hidden' });
    await page.locator('.clear-btn[data-section="Done"]').click();
    await page.waitForSelector('#confirm-modal', { state: 'visible' });
    await page.click('#confirm-ok');
    let end = Date.now() + 4000;
    while (Date.now() < end && sectionText(project1Dir, 'Done').trim()) {
      await sleep(100);
    }
    const txtAfterClear = readTodo(project1Dir);
    check('clear removes every completed task, section stays',
      txtAfterClear.includes('## Done')
      && sectionText(project1Dir, 'Done').trim() === '',
      sectionText(project1Dir, 'Done'));
    await sleep(300);
    check('Done column empty on the board',
      await page.locator('.list[data-section="Done"] .task').count() === 0);

    // 6. drag Todo/Alpha to the top of In Progress
    let res = await page.evaluate(DRAG_JS, ['Alpha', 'In Progress', 0.0]);
    check('drag across columns',
      res === 'ok' && await waitSection(project1Dir, 'In Progress', '- Alpha'),
      res);
    await sleep(300);
    let ip = sectionText(project1Dir, 'In Progress');
    check('dropped task is first in target column',
      ip.indexOf('Alpha') < ip.indexOf('Gamma'), ip);

    // 7. reorder within In Progress: move Alpha (now first) to the end
    res = await page.evaluate(DRAG_JS, ['Alpha', 'In Progress', 0.99]);
    await sleep(400);
    ip = sectionText(project1Dir, 'In Progress');
    check('reorder within column',
      res === 'ok' && ip.indexOf('Gamma') < ip.indexOf('Alpha'), ip);

    // 8. drag to Done: state follows the column, line stays plain
    res = await page.evaluate(DRAG_JS, ['Gamma', 'Done', 0.0]);
    check('drop into Done moves task into Done section',
      res === 'ok' && await waitSection(project1Dir, 'Done', '- Gamma')
      && !readTodo(project1Dir).includes('[x]'), res);
    await sleep(300);

    // 9. drag out of Stash into Todo, then into Stash
    res = await page.evaluate(DRAG_JS, ['Epsilon', 'Todo', 0.0]);
    await sleep(400);
    check('drag out of Stash',
      res === 'ok' && sectionText(project1Dir, 'Todo').includes('Epsilon'),
      res);
    res = await page.evaluate(DRAG_JS, ['Beta', 'Stash', 0.0]);
    await sleep(400);
    check('drop into Stash',
      res === 'ok' && sectionText(project1Dir, 'Stash').includes('Beta'), res);

    // 10. add task: the modal is hidden, "+" next to the counter opens it
    const addBtn = page.locator('.add-btn[data-section="Todo"]');
    const form = page.locator('#task-text');
    check('add-task modal hidden until + is clicked',
      await page.locator('#task-modal').isHidden());
    await addBtn.click();
    check('+ button opens the add-task modal',
      await page.locator('#task-modal').isVisible() && await form.isVisible());
    const maxLength = await form.getAttribute('maxlength');
    check('add input has no length cap', maxLength === null, String(maxLength));
    const tagName = await form.evaluate((el) => el.tagName);
    check('add field is a multiline textarea', tagName === 'TEXTAREA', tagName);
    await form.fill('Fresh task from UI');
    await form.press('Enter');
    check('add task writes to file',
      await waitFile(project1Dir, '- Fresh task from UI'));
    check('Enter closes the add-task modal',
      await page.locator('#task-modal').isHidden());
    await sleep(300);
    check('added task visible on board',
      await page.locator('.task', { hasText: 'Fresh task from UI' }).count() === 1);

    // 10a. Cancel closes the modal and drops the typed text:
    // nothing reaches TODO.md and the board stays unchanged
    await addBtn.click();
    await form.fill('Cancelled task text');
    await page.click('#task-cancel');
    await sleep(300);
    check('Cancel closes the add-task modal',
      await page.locator('#task-modal').isHidden());
    check('Cancel writes nothing to file',
      !readTodo(project1Dir).includes('Cancelled task text'));
    check('Cancel adds nothing to the board',
      await page.locator('.task', { hasText: 'Cancelled task text' }).count() === 0);

    // 10a2. a click on the backdrop keeps the modal open: a misclick
    // outside the dialog must not drop the typed text
    await addBtn.click();
    await form.fill('Keep typing');
    await page.mouse.click(3, 3);
    await sleep(200);
    check('backdrop click keeps the add-task modal open',
      await page.locator('#task-modal').isVisible()
      && await form.inputValue() === 'Keep typing');
    await page.click('#task-cancel');
    await sleep(200);
    check('Cancel still closes after a backdrop click',
      await page.locator('#task-modal').isHidden());

    // 10b. multiline field: a typed line break (Shift+Enter) collapses
    // to a space on submit (a card is one TODO.md line; server rejects \n)
    await addBtn.click();
    await form.click();
    await form.pressSequentially('First line');
    await form.press('Shift+Enter');
    await form.pressSequentially('Second line');
    await page.click('#task-add');
    check('multiline add collapses the line break',
      await waitFile(project1Dir, '- First line Second line'));

    // 10c. tag chips: one click writes a priority tag or #loop; the
    // text stays the source of truth, so typed tags light their chip
    await addBtn.click();
    check('add-task modal shows tag chips',
      await page.locator('#task-chips .chip').count() === 11
      && await page.locator('#task-chips').isVisible());
    const chipTexts = await page.locator('#task-chips .chip').allInnerTexts();
    check('chips carry tag labels',
      JSON.stringify(chipTexts)
      === JSON.stringify(['#high', '#mid', '#low', '#required', '#desired',
        '#idea', '#bug', '#feature', '#refactor', '#research', '#loop']),
      JSON.stringify(chipTexts));
    const chipBorder = await page.locator('.chip[data-prio="high"]')
      .evaluate((el) => getComputedStyle(el).borderTopWidth);
    check('chips have no border', chipBorder === '0px', chipBorder);
    await form.fill('Chip task');
    await page.locator('.chip[data-prio="high"]').click();
    check('High chip appends #high',
      await form.inputValue() === 'Chip task #high', await form.inputValue());
    check('active chip is pressed',
      await page.locator('.chip[data-prio="high"]').getAttribute('aria-pressed')
      === 'true');
    await page.locator('.chip[data-prio="mid"]').click();
    check('priority chips are exclusive',
      await form.inputValue() === 'Chip task #mid', await form.inputValue());
    await page.locator('.chip[data-prio="mid"]').click();
    check('second click removes the priority tag',
      await form.inputValue() === 'Chip task', await form.inputValue());
    await page.locator('.chip[data-loop]').click();
    check('Repeat chip appends #loop',
      await form.inputValue() === 'Chip task #loop', await form.inputValue());
    await page.locator('.chip[data-loop]').click();
    check('second click removes #loop',
      await form.inputValue() === 'Chip task', await form.inputValue());
    await form.fill('Typed #low');
    check('typed tag lights its chip',
      await page.locator('.chip[data-prio="low"]').getAttribute('aria-pressed')
      === 'true');
    await form.fill('#high #low keep spacing');
    await page.locator('.chip[data-prio="low"]').click();
    check('priority chip keeps one tag',
      await form.inputValue() === 'keep spacing #low', await form.inputValue());
    await form.fill('Typed #low');
    await page.locator('.chip[data-prio="high"]').click();
    await page.locator('.chip[data-loop]').click();
    await page.click('#task-add');
    check('chips add their tags to the file',
      await waitFile(project1Dir, '- Typed #high #loop'));
    await addBtn.click();
    check('chips reset when the modal opens',
      await page.locator('#task-chips .chip[aria-pressed="true"]').count() === 0);
    await page.click('#task-cancel');
    await sleep(300);

    // 10d. card shows tags grouped Prio, Need, Type regardless of the
    //      order they have in the task text; unknown tags come last
    //      and the order inside a group follows the text
    await addBtn.click();
    await form.fill('Order #unknown #refactor #desired #idea #HIGH');
    await page.click('#task-add');
    check('tag-order task added',
      await waitFile(project1Dir, '- Order #unknown #refactor #desired #idea #HIGH'));
    const orderCard = page
      .locator('.task[data-raw="Order #unknown #refactor #desired #idea #HIGH"]');
    await orderCard.waitFor({ timeout: 4000 });
    const orderTags = await orderCard.locator('.tags i').allInnerTexts();
    check('card groups tags Prio, Need, Type',
      JSON.stringify(orderTags)
      === JSON.stringify(['#HIGH', '#desired', '#idea', '#refactor', '#unknown']),
      JSON.stringify(orderTags));
    check('uppercase priority tag marks the card',
      await orderCard.evaluate((el) => el.classList.contains('prio-high')));

    // 11. delete button removes the task from file and board
    await addBtn.click();
    await form.fill('Doomed to die');
    await form.press('Enter');
    check('pre-delete: task added', await waitFile(project1Dir, '- Doomed to die'));
    await sleep(300);
    const doomed = page.locator('.task', { hasText: 'Doomed to die' });
    await doomed.hover();
    await doomed.locator('.del').click();
    let goneUi = true;
    try {
      await page.locator('.task', { hasText: 'Doomed to die' })
        .waitFor({ state: 'detached', timeout: 4000 });
    } catch {
      goneUi = false;
    }
    check('delete button removes task from board', goneUi);
    check('delete removes task from file',
      !readTodo(project1Dir).includes('Doomed to die'));

    // 12. a double-click on x must delete exactly one task, not two;
    //      the bystander sits after the victim so a stale second
    //      delete would silently remove it too
    await addBtn.click();
    await form.fill('Double click victim');
    await form.press('Enter');
    check('pre-dblclick: task added',
      await waitFile(project1Dir, '- Double click victim'));
    await addBtn.click();
    await form.fill('Double click bystander');
    await form.press('Enter');
    check('pre-dblclick: bystander added',
      await waitFile(project1Dir, '- Double click bystander'));
    await sleep(300);
    const victim = page.locator('.task', { hasText: 'Double click victim' });
    await victim.hover();
    const vbox = await victim.locator('.del').boundingBox();
    const cntBefore = await page
      .locator('.list[data-section="Todo"] .task').count();
    await page.mouse.dblclick(vbox.x + vbox.width / 2, vbox.y + vbox.height / 2);
    await sleep(1000);
    const cntAfter = await page
      .locator('.list[data-section="Todo"] .task').count();
    const txtDbl = readTodo(project1Dir);
    check('double-click deletes exactly one task',
      cntAfter === cntBefore - 1
      && !txtDbl.includes('Double click victim')
      && txtDbl.includes('Double click bystander'),
      cntBefore + ' -> ' + cntAfter);

    // 13. a mutation carrying a stale rev must be refused with 409
    //      plus the current board, leaving the file untouched —
    //      the raw branch lives in test/api.js, here is the client
    //      side of it
    // the same staleness through the UI: type into the add form, let
    // the file change outside (the SSE update queues behind the open
    // form), submit — the client auto-retries once on 409 for 'add',
    // adopts the fresh board and saves the typed text
    await addBtn.click();
    await form.fill('Typed before the external change');
    writeTodo(project1Dir, readTodo(project1Dir).replace(
      '## Todo\n', '## Todo\n- External before 409\n'));
    await sleep(1000); // the SSE update arrives and is queued
    await form.press('Enter');
    await sleep(1000); // auto-retry happens here
    check('UI 409 auto-retries add and saves typed text',
      await waitFile(project1Dir, '- Typed before the external change')
      && await page.locator('.task', { hasText: 'External before 409' })
        .count() === 1);

    // 14-16. request guards, Host rule, project wording and newline
    //        section names moved to test/api.js (no browser needed)

    // 17. edit modal: pencil opens it, Escape cancels, Enter saves
    let fresh = page.locator('.task', { hasText: 'Fresh task from UI' });
    await fresh.hover();
    await fresh.locator('.edit-btn').click();
    const editInput = page.locator('#task-text');
    await editInput.waitFor({ timeout: 3000 });
    const modalTitle = await page.locator('#task-modal-title').textContent();
    const addLabel = await page.locator('#task-add').innerText();
    check('pencil opens the edit modal',
      await page.locator('#task-modal').isVisible()
      && modalTitle === 'Edit task' && addLabel === 'Save',
      JSON.stringify([modalTitle, addLabel]));
    check('edit field holds the card text',
      await editInput.inputValue() === 'Fresh task from UI',
      await editInput.inputValue());
    const editMax = await editInput.getAttribute('maxlength');
    check('edit input has no length cap', editMax === null, String(editMax));
    await editInput.press('Escape');
    check('Escape cancels edit',
      await page.locator('#task-modal').isHidden()
      && await page.locator('.task', { hasText: 'Fresh task from UI' }).count() === 1);
    fresh = page.locator('.task', { hasText: 'Fresh task from UI' });
    await fresh.hover();
    await fresh.locator('.edit-btn').click();
    await page.locator('#task-text').fill('Fresh task from UI v2');
    await page.locator('#task-add').click();
    check('Save writes edit to file',
      await waitFile(project1Dir, 'Fresh task from UI v2'));
    let editedUi = true;
    try {
      await page.locator('.task', { hasText: 'Fresh task from UI v2' })
        .waitFor({ timeout: 4000 });
    } catch {
      editedUi = false;
    }
    check('edited task visible on board', editedUi);

    // 18. edit field grows to fit a long text (wraps, no single line)
    const longText = ('очень длинная задача для проверки переноса '.repeat(6))
      .trim();
    await addBtn.click();
    await form.fill(longText);
    await form.press('Enter');
    check('long task added', await waitFile(project1Dir, longText.slice(0, 30)));
    await sleep(300);
    const longCard = page.locator('.task', { hasText: longText.slice(0, 30) });
    await longCard.hover();
    await longCard.locator('.edit-btn').click();
    const longTa = page.locator('#task-text');
    await longTa.waitFor({ timeout: 3000 });
    const longBox = await longTa.boundingBox();
    check('edit field grows to fit long text',
      Boolean(longBox) && longBox.height > 40,
      longBox ? String(longBox.height) : String(longBox));
    await longTa.press('Escape');

    // 19. SSE: file change made externally appears without reload
    writeTodo(project1Dir, readTodo(project1Dir).replace(
      '## Todo\n', '## Todo\n- External push #high\n'));
    try {
      await page.locator('.task', { hasText: 'External push' })
        .waitFor({ timeout: 4000 });
      check('SSE pushes external edit to browser', true);
    } catch (e) {
      check('SSE pushes external edit to browser', false, e.message);
    }

    // a transient lock on the file must not blank the board: hold a
    // byte-range lock on byte 0, change the file through a second
    // handle so the watcher fires while every read fails, and require
    // the last good board to stay on screen until the lock drops
    let lockPy = null;
    const lockFile = path.join(project1Dir, 'TODO.md');
    const whole = fs.readFileSync(lockFile);
    const needle = Buffer.from('## Todo\n');
    const insertAt = whole.indexOf(needle);
    const changed = insertAt === -1 ? whole : Buffer.concat([
      whole.slice(0, insertAt),
      Buffer.from('## Todo\n- Changed under lock #low\n'),
      whole.slice(insertAt + needle.length),
    ]);
    if (process.platform === 'win32') {
      try {
        lockPy = await lockByte(lockFile);
      } catch (e) {
        check('locked file read keeps the board on screen', false, e.message);
      }
    } else {
      skip('locked file read keeps the board on screen', 'windows only');
    }
    if (lockPy) {
      // byte 0 stays locked, bytes 1.. are free to rewrite: the closed
      // second handle fires the folder watcher
      const fd = fs.openSync(lockFile, 'r+');
      fs.writeSync(fd, changed, 1, changed.length - 1, 1);
      fs.closeSync(fd);
      await sleep(1500); // debounce 80ms + the retry window
      const onScreen = await page
        .locator('.task', { hasText: 'External push' }).count() === 1;
      const notice = await page.locator('#notice').innerText();
      const noVanish = !notice.includes('not found');
      check('locked file read keeps the board on screen',
        onScreen && noVanish, JSON.stringify([onScreen, noVanish]));
      await unlockByte(lockPy);
    }
    // recovery: once the lock is gone the next external change lands
    writeTodo(project1Dir, readTodo(project1Dir).replace(
      '## Todo\n', '## Todo\n- Lock recovered #low\n'));
    try {
      await page.locator('.task', { hasText: 'Lock recovered' })
        .waitFor({ timeout: 4000 });
      check('board updates after the lock drops', true);
    } catch (e) {
      check('board updates after the lock drops', false, e.message);
    }

    // 20. an external update must not wipe an open editor
    const editCard = page.locator('.task', { hasText: 'Fresh task from UI' })
      .first();
    await editCard.hover();
    await editCard.locator('.edit-btn').click();
    const ta = page.locator('#task-text');
    await ta.waitFor({ timeout: 3000 });
    await ta.fill('набранный текст не должен исчезнуть');
    writeTodo(project1Dir, readTodo(project1Dir).replace(
      '## Todo\n', '## Todo\n- during edit #low\n'));
    await sleep(1000);
    const stillThere = await page.locator('#task-modal').isVisible()
      && await page.locator('#task-text').inputValue()
        === 'набранный текст не должен исчезнуть';
    check('external update keeps the open editor intact', stillThere);
    await ta.press('Escape');
    await sleep(500);
    check('queued update applies after editor closes',
      await page.locator('.task', { hasText: 'during edit' }).count() === 1);

    // 21. the search field highlights matching cards and counts them
    await page.fill('#search', 'Fresh task');
    const hits = await page.locator('.task.search-hit').count();
    check('search highlights matching cards', hits >= 1, hits);
    const countVisible = await page.locator('#search-count').isVisible();
    const countText = await page.locator('#search-count').innerText();
    check('search count matches the highlights',
      countVisible && countText === String(hits),
      JSON.stringify([countText, hits]));
    check('search keeps non-matching cards plain',
      await page.locator('.task').count() > hits,
      JSON.stringify([await page.locator('.task').count(), hits]));
    await page.click('#search-clear');
    check('search clear empties the field and the highlight',
      await page.locator('#search').inputValue() === ''
      && await page.locator('.task.search-hit').count() === 0);

    // ---------- tabs & projects modal ----------

    // 22. "+" opens the projects modal, it lists projects with checkboxes
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.waitForSelector('#projects-list .proj-row');
    check('projects modal opens with project rows',
      await page.locator('#projects-list .proj-row').count() >= 2);

    // 23. global project is always in list
    check('global project in list',
      await page.locator('#projects-list .proj-name.global').count() === 1);

    // 24. create a new project from a modal with the same design as
    //     the projects window: name field, Create/Cancel actions
    createdName = 'e2e-new-' + testSuffix;
    await page.click('#projects-create');
    await page.waitForSelector('#create-modal', { state: 'visible' });
    check('create project opens its own modal',
      await page.locator('#create-name').isVisible()
      && await page.locator('#create-ok').isVisible()
      && await page.locator('#create-cancel').isVisible());
    await page.fill('#create-name', createdName);
    await page.click('#create-ok');
    await page.waitForSelector('#create-modal', { state: 'hidden' });
    await page.waitForSelector('input[data-project="' + createdName + '"]');
    check('create project adds it to the list',
      await page.locator('input[data-project="' + createdName + '"]').count() === 1);
    check('create project writes TODO.md',
      fs.existsSync(path.join(baseDir, createdName, 'TODO.md')));
    // an invalid name shows the inline error, the modal stays open
    await page.click('#projects-create');
    await page.waitForSelector('#create-modal', { state: 'visible' });
    await page.fill('#create-name', 'bad name');
    await page.click('#create-ok');
    await page.waitForSelector('#create-error:not([hidden])');
    const createErr = await page.locator('#create-error').innerText();
    check('create project shows an inline error',
      await page.locator('#create-modal').isVisible()
      && createErr.toLowerCase().includes('invalid'), createErr);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#create-modal', { state: 'hidden' });

    // delete the created project through the row action and confirm
    const row = page.locator('.proj-row', {
      has: page.locator('input[data-project="' + createdName + '"]'),
    });
    await row.hover();
    await row.locator('.delete-project').click();
    await page.waitForSelector('#confirm-modal', { state: 'visible' });
    await page.click('#confirm-ok');
    await page.waitForSelector('input[data-project="' + createdName + '"]',
      { state: 'detached' });
    check('delete project removes its row',
      await page.locator('input[data-project="' + createdName + '"]').count() === 0);
    check('delete project removes its folder',
      !fs.existsSync(path.join(baseDir, createdName)));

    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });

    // 25. open project2 by checking its checkbox
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    const checkbox = page.locator('input[data-project="' + project2Name + '"]');
    if (await checkbox.count() > 0) {
      await checkbox.check();
      // the modal stays open after a checkbox click: pick several
      // projects in a row without reopening the window
      check('checkbox keeps projects modal open',
        await page.locator('#projects-modal').isVisible());
      await page.locator('.tab.active .name', { hasText: project2Name })
        .waitFor({ timeout: 5000 });
      check('checkbox opens project as tab',
        await page.locator('#tab-list .tab').count() === 2
        && await page.locator('.tab.active .name').innerText() === project2Name);
      // the clicked row keeps focus on its checkbox; the delete icon
      // must still hide when the mouse pointer leaves that row
      await page.mouse.move(5, 5);
      const deleteIcon = page.locator(
        '.proj-row input[data-project="' + project2Name + '"] ~ .delete-project');
      const iconOpacity = await deleteIcon
        .evaluate((el) => getComputedStyle(el).opacity);
      check('delete icon hides after pointer leaves the row',
        iconOpacity === '0', iconOpacity);
      await page.click('#projects-close');
      await page.waitForSelector('#projects-modal', { state: 'hidden' });
    } else {
      check('project2 found in list', false, 'project2 not in modal list');
    }

    // 26. this project has only Todo + lowercase "done": the board
    //      draws those two and no phantom canonical columns; the
    //      column count and the clear button treat "done" as Done
    const colCount = await page.locator('#board .col').count();
    check('project renders only its own sections', colCount === 2, colCount);
    const doneCount = await page.locator('.col[data-section="done"] .count')
      .innerText();
    check('lowercase done column counts its own tasks',
      doneCount === '1', doneCount);
    check('clear button on the lowercase done column',
      await page.locator('.col[data-section="done"] .clear-btn').count() === 1
      && await page.locator('.col[data-section="Done"]').count() === 0);
    let status = await postRaw(JSON.stringify({
      project: project2Name, action: 'add',
      section: 'Done', text: 'Lands in lowercase section',
    }));
    let subTxt = readTodo(project2Dir);
    check('API resolves Done to the lowercase done section',
      status === 200 && !subTxt.includes('## Done')
      && subTxt.split('## done')[1].includes('Lands in lowercase section'),
      subTxt);

    // 27. the file repeats "## Todo": its second batch of tasks
    //      must show up in the one Todo column, and the next
    //      rewrite must leave a single heading behind
    check('tasks from a duplicate section stay on the board',
      await page.locator('.list[data-section="Todo"] .task').count() === 2
      && await page.locator('.task', { hasText: 'Also in todo' }).count() === 1,
      await page.locator('.list[data-section="Todo"] .task').count());
    status = await postRaw(JSON.stringify({
      project: project2Name, action: 'add',
      section: 'Todo', text: 'After the merge',
    }));
    subTxt = readTodo(project2Dir);
    check('rewrite collapses the duplicate heading',
      status === 200 && subTxt.split('## Todo').length - 1 === 1
      && subTxt.includes('Also in todo') && subTxt.includes('After the merge'),
      subTxt);

    // 28. tabs and active tab survive reload
    await page.reload();
    await page.waitForSelector('.task');
    check('tabs persist after reload',
      await page.locator('#tab-list .tab').count() === 2);
    check('active tab restored after reload',
      await page.locator('.tab.active .name').innerText() === project2Name
      && await page.locator('.task', { hasText: 'Sub task' }).count() === 1);

    // 29. the URL is the single source of the active project: a
    //      stale tb-active must neither steer a bare reload nor be
    //      written back by the app
    await page.evaluate(
      (v) => localStorage.setItem('tb-active', v),
      String(project2Dir));
    await page.evaluate(() => {
      const u = new URL(location.href);
      u.searchParams.delete('project');
      history.replaceState(null, '', u);
    });
    await page.reload();
    await page.waitForSelector('#tab-list .tab');
    check('bare reload opens the first tab, tb-active ignored',
      await page.locator('.tab.active .name').innerText() === project1Name,
      await page.locator('.tab.active .name').innerText());
    await page.locator('.tab', { hasText: project2Name }).click();
    const tbActive = await page.evaluate("localStorage.getItem('tb-active')");
    check('tb-active stays unread after a tab switch', tbActive === null,
      String(tbActive));

    // 30. switching tabs changes board and URL
    await page.locator('.tab[data-i="0"]').click();
    try {
      await page.locator('.task', { hasText: 'Fresh task from UI' })
        .waitFor({ timeout: 4000 });
      check('switch back to first tab', true);
    } catch (e) {
      check('switch back to first tab', false, e.message);
    }
    const activeUrl = new URL(page.url()).searchParams.get('project') || '';
    check('URL follows active tab', activeUrl === project1Name, activeUrl);

    // 31. dragging a tab along the strip changes the tab order and
    //      nothing else: the active project and the URL stay put
    res = await page.evaluate(TAB_DRAG_JS,
      [project2Name, project1Name, 'before']);
    await sleep(300);
    let names = await page.evaluate(
      () => [...document.querySelectorAll('#tab-list .tab .name')]
        .map((e) => e.textContent));
    check('dragging a tab before another reorders the strip',
      res === 'ok'
      && JSON.stringify(names) === JSON.stringify([project2Name, project1Name]),
      JSON.stringify([res, names]));
    check('tab reorder keeps the active project',
      await page.locator('.tab.active .name').innerText() === project1Name
      && await page.locator('.task', { hasText: 'Fresh task from UI' }).count() === 1,
      await page.locator('.tab.active .name').innerText());
    const savedTabs = await page.evaluate(
      "JSON.parse(localStorage.getItem('tb-tabs'))");
    check('tab order is saved',
      JSON.stringify(savedTabs.map((t) => t.name))
      === JSON.stringify([project2Name, project1Name]),
      JSON.stringify(savedTabs));
    await page.reload();
    await page.waitForSelector('#tab-list .tab');
    names = await page.evaluate(
      () => [...document.querySelectorAll('#tab-list .tab .name')]
        .map((e) => e.textContent));
    check('tab order survives reload',
      JSON.stringify(names) === JSON.stringify([project2Name, project1Name]),
      JSON.stringify(names));
    res = await page.evaluate(TAB_DRAG_JS, [project2Name, project1Name, 'after']);
    await sleep(300);
    names = await page.evaluate(
      () => [...document.querySelectorAll('#tab-list .tab .name')]
        .map((e) => e.textContent));
    check('dragging a tab to the end restores the order',
      res === 'ok'
      && JSON.stringify(names) === JSON.stringify([project1Name, project2Name]),
      JSON.stringify([res, names]));

    // 32. tab label stays centred (no close ✕ on the tab)
    const closeCount = await page.locator('.tab .x, .tab [data-close]').count();
    check('tab has no close button', closeCount === 0, closeCount);
    const topAlign = await page.evaluate(
      () => getComputedStyle(document.querySelector('.tab.active .name')).textAlign);
    check('tab label is centred', topAlign === 'center', topAlign);

    const centreDelta = await page.evaluate(() => {
      const tab = document.querySelector('.tab.active');
      const label = tab.querySelector('.name');
      const t = tab.getBoundingClientRect();
      const l = label.getBoundingClientRect();
      return Math.abs((l.left + l.width / 2) - (t.left + t.width / 2));
    });
    check('tab label sits in the middle of the tab',
      centreDelta <= 1, String(Math.round(centreDelta * 10) / 10));
    await page.mouse.move(5, 400);

    // 33. Phase 3: skill script edits TODO.md -> browser updates over SSE
    if (!fs.existsSync(BOARD_PY)) {
      console.log('SKIP skill script not installed: ' + BOARD_PY);
    } else {
      const doneRun = spawnSync('python', [
        BOARD_PY, 'done', 'External push', '--project', project1Name,
      ], { encoding: 'utf8' });
      check('skill /done moves task to Done',
        doneRun.status === 0
        && sectionText(project1Dir, 'Done').includes('External push'),
        (doneRun.stdout || '') + (doneRun.stderr || ''));
      try {
        await page.locator('.list[data-section="Done"] .task',
          { hasText: 'External push' }).waitFor({ timeout: 4000 });
        check('skill edit reaches browser over SSE', true);
      } catch (e) {
        check('skill edit reaches browser over SSE', false, e.message);
      }
      const statsRun = spawnSync('python', [
        BOARD_PY, 'stats', '--project', project1Name,
      ], { encoding: 'utf8' });
      check('skill stats reads the open project',
        statsRun.status === 0
        && (statsRun.stdout || '').includes('Project: ' + project1Name)
        && (statsRun.stdout || '').includes('not processed'),
        statsRun.stdout || '');
    }

    // 34. closing a tab via the projects modal activates the neighbor,
    //     then closing the last tab shows the empty state
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.locator('input[data-project="' + project1Name + '"]').uncheck();
    check('uncheck keeps projects modal open',
      await page.locator('#projects-modal').isVisible());
    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });
    let neighborOk = true;
    try {
      await page.locator('.task', { hasText: 'Sub task' }).waitFor({ timeout: 4000 });
    } catch {
      neighborOk = false;
    }
    check('closing active tab activates neighbor',
      await page.locator('#tab-list .tab').count() === 1 && neighborOk);
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.locator('input[data-project="' + project2Name + '"]').uncheck();
    check('uncheck keeps projects modal open',
      await page.locator('#projects-modal').isVisible());
    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });
    check('empty state after closing last tab',
      await page.locator('#empty-add').count() === 1);
    check('SSE dot hidden without project', await page.locator('#conn').isHidden());

    // 35. empty state button opens the projects modal, Escape closes it
    await page.click('#empty-add');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    const opened = await page.locator('#projects-modal').isVisible();
    await page.keyboard.press('Escape');
    await sleep(200);
    check('empty-state button opens projects modal, Escape closes',
      opened && await page.locator('#projects-modal').isHidden());

    // 36. F5 after closing the last tab must stay empty —
    // stale pre-tabs keys used to resurrect a closed project
    await page.evaluate(() => {
      localStorage.setItem('tb-folder', 'C:/legacy/tb2');
      localStorage.setItem('tb-active', 'C:/legacy/tb2');
    });
    await page.reload();
    await sleep(300);
    check('F5 after closing last tab stays empty',
      await page.locator('#empty-add').count() === 1,
      await page.locator('#tab-list .tab').count());

    // 37. a stale ?project= left in the URL must NOT resurrect a
    // closed project on reload (another board tab's F5 used to)
    await page.evaluate(() => {
      const u = new URL(location.href);
      u.searchParams.set('project', 'legacy-project');
      history.replaceState(null, '', u);
    });
    await page.reload();
    await sleep(300);
    check('stale project param in URL does not resurrect on F5',
      await page.locator('#empty-add').count() === 1
      && await page.locator('#tab-list .tab').count() === 0,
      await page.locator('#tab-list .tab').count());

    // 38. create a new project from the projects modal, open it
    await page.click('#empty-add');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.click('#projects-create');
    await page.waitForSelector('#create-modal', { state: 'visible' });
    await page.fill('#create-name', 'created-in-test');
    await page.click('#create-ok');
    await page.waitForSelector('#create-modal', { state: 'hidden' });
    await page.waitForSelector('input[data-project="created-in-test"]');
    await page.locator('input[data-project="created-in-test"]').check();
    check('new project modal stays open after check',
      await page.locator('#projects-modal').isVisible());
    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });
    check('new project opens as a tab',
      await page.locator('#tab-list .tab').count() === 1
      && await page.locator('.tab.active .name').innerText() === 'created-in-test',
      await page.locator('#tab-list .tab').count());
    // close it again: the resource-limit checks below assume no tab
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.locator('input[data-project="created-in-test"]').uncheck();
    check('new project modal stays open after uncheck',
      await page.locator('#projects-modal').isVisible());
    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });
    await page.waitForSelector('#empty-add');

    // 39. favicon: linked in the head and served as image/svg+xml
    check('favicon link tag present',
      await page.locator('link[rel="icon"][href="/favicon.svg"]').count() === 1);
    const favResp = await page.request.get('http://localhost:' + PORT + '/favicon.svg');
    const favType = (favResp.headers()['content-type'] || '');
    check('favicon.svg served with svg content type',
      favResp.status() === 200 && favType.includes('image/svg+xml'),
      JSON.stringify([favResp.status(), favType]));

    // 40. resource limits: no watcher on a drive root, folder state
    //     released after the last client leaves, SSE connection cap.
    //     The open tab holds one stream (project1).
    // The tabs were closed earlier, so open a fresh SSE stream for
    // project1 before checking that a watcher is attached.
    const p1Resp = await sseOpen(PORT, project1Name);
    let st = await apiState(PORT);
    const project1Path = String(project1Dir).toLowerCase();
    const mine = (st.projects || []).find(
      (f) => f.folder.toLowerCase() === project1Path);
    check('attached client gets a folder watcher',
      Boolean(mine) && mine.watcher === true && mine.clients === 1,
      JSON.stringify(mine));

    const watched = path.join(baseDir, 'watchtarget');
    fs.mkdirSync(watched, { recursive: true });
    fs.writeFileSync(path.join(watched, 'TODO.md'),
      '# Tasks\n\n## Todo\n- Watched task\n', 'utf8');
    await new Promise((resolve, reject) => {
      const data = JSON.stringify({ name: 'watchtarget' });
      const req = http.request({
        host: 'localhost', port: PORT, path: '/api/projects', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
      }, (res) => {
        res.resume();
        res.on('end', resolve);
      });
      req.on('error', reject);
      req.end(data);
    });
    const wtResp = await sseOpen(PORT, 'watchtarget');
    st = await apiState(PORT);
    const wtEntry = (st.projects || []).find(
      (f) => f.folder.toLowerCase() === String(watched).toLowerCase());
    check('attached client gets a folder watcher (second project)',
      Boolean(wtEntry) && wtEntry.watcher === true && wtEntry.clients === 1,
      JSON.stringify(wtEntry));
    wtResp.destroy();
    let released = false;
    end = Date.now() + 4000;
    while (Date.now() < end) {
      st = await apiState(PORT);
      if (!(st.projects || []).some(
        (f) => f.folder.toLowerCase() === String(watched).toLowerCase())) {
        released = true;
        break;
      }
      await sleep(100);
    }
    check('folder state released after the last client leaves', released);
    p1Resp.destroy();
    await sleep(200); // release project1 watcher before the cap test

    // fill streams up to the cap (MAX_SSE_CLIENTS=5), then refuse
    const raw = [];
    for (let i = 0; i < 10; i++) {
      if ((await apiState(PORT)).sse >= 5) break;
      raw.push(await sseOpen(PORT, 'watchtarget'));
    }
    st = await apiState(PORT);
    let refused = false;
    try {
      const extra = await sseOpen(PORT, 'watchtarget');
      extra.destroy();
      refused = false;
    } catch (e) {
      refused = e.status === 503;
    }
    check('SSE connection cap refuses the extra client',
      st.sse === 5 && refused, st.sse);
    const errs = (await apiState(PORT)).errors || [];
    check('SSE cap refusal recorded on /api/state',
      errs.some((e) => e.kind === 'http' && String(e.detail).startsWith('503')),
      JSON.stringify(errs.slice(-3)));
    for (const s of raw) s.destroy();

    // a read error at connect time must fail the request instead of
    // leaking a cap slot and a folder watcher: cleanup used to be
    // registered only after the initial board read
    await sseOpen(PORT, project1Name); // keep one live client
    const broken = path.join(baseDir, 'brokentarget');
    fs.mkdirSync(broken, { recursive: true });
    fs.mkdirSync(path.join(broken, 'TODO.md')); // a directory: EISDIR
    await new Promise((resolve, reject) => {
      const data = JSON.stringify({ name: 'brokentarget' });
      const req = http.request({
        host: 'localhost', port: PORT, path: '/api/projects', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
        },
      }, (res) => {
        res.resume();
        res.on('end', resolve);
      });
      req.on('error', reject);
      req.end(data);
    });
    end = Date.now() + 4000;
    while (Date.now() < end && (await apiState(PORT)).sse !== 1) {
      await sleep(100); // let the closed streams above finish
    }
    for (let i = 0; i < 3; i++) {
      try {
        const s = await sseOpen(PORT, 'brokentarget');
        s.destroy();
      } catch {
        // the failed connect is the expected outcome
      }
    }
    st = await apiState(PORT);
    const leak = (st.projects || []).find(
      (f) => f.folder.toLowerCase() === String(broken).toLowerCase());
    check('SSE read error leaks no slot and no watcher',
      st.sse === 1 && !leak, JSON.stringify([st.sse, leak]));
    fs.rmSync(broken, { recursive: true, force: true });

    // 41. the open project's folder disappears: reloading the page
    //     fails to load it and the board must not keep the previous
    //     project's cards on screen. Re-open project1 first: the tab
    //     tests above closed every tab, so the reload would otherwise
    //     show the plain empty state instead of a failed load.
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.locator('input[data-project="' + project1Name + '"]').check();
    check('check keeps projects modal open',
      await page.locator('#projects-modal').isVisible());
    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });
    await page.locator('.tab', { hasText: project1Name }).click();
    await sleep(400);
    fs.rmSync(project1Dir, { recursive: true, force: true });
    await page.reload();
    let emptyOk = true;
    try {
      await page.locator('#board .empty').waitFor({ state: 'visible', timeout: 4000 });
    } catch {
      emptyOk = false;
    }
    check('failed project load shows an empty board',
      emptyOk && await page.locator('#board .task').count() === 0,
      (await page.locator('#board').innerText()).slice(0, 120));
    const failNotice = await page.locator('#notice').innerText();
    check('failed project load shows an error notice',
      await page.locator('#notice').isVisible()
      && failNotice.includes('Failed to load'), failNotice);
    check('failed load shows its own state with a Retry button',
      await page.locator('#retry-load').isVisible()
      && (await page.locator('#board .empty').innerText()).includes(project1Name));
    await sleep(4500); // a sticky error must outlive the normal 3s fade
    check('failed-load notice does not fade by itself',
      await page.locator('#notice').isVisible());

    // New: a plain notice (not an error) hides itself after 3s.
    await page.click('#settings-btn');
    await page.waitForSelector('#settings-modal', { state: 'visible' });
    await page.click('#settings-tab-system');
    await page.click('#settings-clear-logs');
    let plainShown = false;
    end = Date.now() + 3000;
    while (Date.now() < end) {
      if ((await page.locator('#notice').innerText()).includes('Deleted')) {
        plainShown = true;
        break;
      }
      await sleep(100);
    }
    await sleep(3500);
    check('plain notice hides itself after 3s',
      plainShown && await page.locator('#notice').isHidden(),
      await page.locator('#notice').innerText());
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings-modal', { state: 'hidden' });

    // New: when the folder is gone, the UI must offer to recreate the project
    // or to close its tab.
    check('failed load shows Create project button',
      await page.locator('#recreate-project').isVisible(),
      'button id="recreate-project" type="button"');
    check('failed load shows Close tab button',
      await page.locator('#close-failed-tab').isVisible(),
      'button id="close-failed-tab" class="ghost" type="button"');

    // Retry re-issues the load for the same project: bring the folder
    // back and the board loads without a page reload
    fs.mkdirSync(project1Dir, { recursive: true });
    fs.writeFileSync(path.join(project1Dir, 'TODO.md'),
      '# Tasks\n\n## Todo\n- Back after retry\n', 'utf8');
    let clicked = true;
    try {
      await page.click('#retry-load', { timeout: 2000 });
    } catch {
      clicked = false;
    }
    let loaded = false;
    end = Date.now() + 5000;
    while (Date.now() < end) {
      if (await page.locator('#board .task', { hasText: 'Back after retry' })
        .count() === 1) {
        loaded = true;
        break;
      }
      await sleep(200);
    }
    check('Retry re-issues the load request',
      clicked && loaded
      && await page.locator('#retry-load').count() === 0
      && await page.locator('#notice').isHidden(),
      JSON.stringify([clicked, loaded,
        (await page.locator('#board').innerText()).slice(0, 80)]));

    // New: recreating the project brings the board back without a reload.
    check('recreate button is gone after load',
      await page.locator('#recreate-project').count() === 0);
    fs.rmSync(project1Dir, { recursive: true, force: true });
    await page.reload();
    await page.locator('#recreate-project').waitFor({ state: 'visible', timeout: 4000 });
    await page.click('#recreate-project');
    let loaded2 = false;
    end = Date.now() + 5000;
    while (Date.now() < end) {
      if (await page.locator('#board .col').count() === 4) {
        loaded2 = true;
        break;
      }
      await sleep(200);
    }
    check('Create project recreates the folder and loads the board',
      loaded2 && await page.locator('#retry-load').count() === 0
      && await page.locator('#notice').isHidden(),
      JSON.stringify([loaded2,
        (await page.locator('#board').innerText()).slice(0, 80)]));

    // New: closing the failed tab closes every tab.
    fs.rmSync(project1Dir, { recursive: true, force: true });
    await page.reload();
    await page.locator('#close-failed-tab').waitFor({ state: 'visible', timeout: 4000 });
    await page.click('#close-failed-tab');
    check('closing failed tab closes every tab',
      await page.locator('.tab').count() === 0,
      'tabs: ' + await page.locator('.tab').count());
    check('empty board shown after closing last tab',
      await page.locator('#board .empty').isVisible()
      && (await page.locator('#board').innerText()).includes('No project open'));

    // 42. verify project list in modal still works after all this
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.waitForSelector('#projects-list .proj-row');
    check('projects modal still works',
      await page.locator('#projects-list .proj-row').count() >= 1);
    await page.click('#projects-close');

    // 43. settings button opens the settings modal, Escape closes it
    await page.click('#settings-btn');
    await page.waitForSelector('#settings-modal', { state: 'visible' });
    check('settings button opens settings modal',
      await page.locator('#settings-modal').isVisible());
    check('settings shows vertical tab rail on the left',
      await page.locator('#settings-nav').isVisible());
    check('general tab is the default settings tab',
      await page.locator('#settings-tab-general').getAttribute('aria-selected')
      === 'true');
    check('settings footer shows the server version',
      (await page.locator('.settings-footer-version').innerText())
        .startsWith('Task Board v'));
    check('general tab hides the restart server button',
      await page.locator('#settings-restart').isHidden());
    check('general tab hides the LAN access toggle',
      await page.locator('#lan-access').isHidden());
    await page.locator('#settings-tab-theme').click();
    await page.waitForSelector('#settings-body .theme-options', { state: 'visible' });
    check('theme tab renders the theme picker',
      await page.locator('#settings-body .theme-opt[data-theme]').count() === 2);
    check('theme tab renders the tabs position picker',
      await page.locator('#settings-body .tabs-pos-opt').count() === 2);
    await page.locator('#settings-tab-lan').click();
    await page.waitForSelector('#settings-body #lan-access', { state: 'visible' });
    check('lan tab renders the LAN access toggle',
      await page.locator('#lan-access').isVisible());
    check('lan tab hides the server port',
      await page.locator('#settings-body label', { hasText: 'Server port' })
        .count() === 0);
    check('lan tab is selected before system',
      await page.locator('#settings-tab-lan').getAttribute('aria-selected')
      === 'true');
    await page.locator('#settings-tab-system').click();
    check('system tab renders the server status',
      await page.locator('#settings-body .chip.done').isVisible());
    check('system tab renders the server port',
      await page.locator('#settings-body label', { hasText: 'Server port' })
        .count() === 1);
    check('system tab shows the port as a number field',
      await page.locator('#server-port').getAttribute('type') === 'number');
    check('PORT env var locks the port field',
      await page.locator('#server-port').isDisabled());
    check('system tab shows the restart server button',
      await page.locator('#settings-restart').isVisible());
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings-modal', { state: 'hidden' });
    check('Escape closes settings modal',
      await page.locator('#settings-modal').isHidden());

    // 43b. project tabs: left rail position, collapse, width and a
    //      card dragged onto another project's tab
    await page.click('#settings-btn');
    await page.waitForSelector('#settings-modal', { state: 'visible' });
    await page.locator('#settings-tab-theme').click();
    await page.waitForSelector('#settings-body .tabs-pos-opt', { state: 'visible' });
    const searchBoxTop = await page.locator('#search').boundingBox();
    await page.locator('#settings-body .tabs-pos-opt[data-tabs-pos="left"]').click();
    check('tabs position left applies the left rail',
      await page.evaluate(() => document.body.classList.contains('tabs-left')));
    const searchBoxLeft = await page.locator('#search').boundingBox();
    check('search field keeps its place in left tabs mode',
      JSON.stringify(searchBoxTop) === JSON.stringify(searchBoxLeft),
      JSON.stringify([searchBoxTop, searchBoxLeft]));
    const headerBox = await page.locator('header').boundingBox();
    const tabsBox = await page.locator('#tabs').boundingBox();
    check('left tabs rail starts right under the header',
      Math.abs(tabsBox.y - (headerBox.y + headerBox.height)) <= 1,
      JSON.stringify([tabsBox, headerBox]));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings-modal', { state: 'hidden' });

    createTestProject(baseDir, project1Name);
    await page.click('#add-tab');
    await page.waitForSelector('#projects-modal', { state: 'visible' });
    await page.locator('input[data-project="' + project1Name + '"]').check();
    await page.locator('input[data-project="' + project2Name + '"]').check();
    await page.click('#projects-close');
    await page.waitForSelector('#projects-modal', { state: 'hidden' });
    await page.waitForSelector('#tab-list .tab');
    await page.locator('.tab', { hasText: project1Name }).click();
    await page.waitForSelector('#board .task');
    check('tab name aligns left in left tabs mode',
      await page.evaluate(
        () => getComputedStyle(document.querySelector('#tab-list .tab .name')).textAlign)
      === 'left');
    res = await page.evaluate(TAB_DRAG_JS, [project2Name, project1Name, 'before']);
    await sleep(300);
    names = await page.evaluate(
      () => [...document.querySelectorAll('#tab-list .tab .name')]
        .map((e) => e.textContent));
    check('dragging a tab up in left mode reorders the rail',
      res === 'ok'
      && JSON.stringify(names) === JSON.stringify([project2Name, project1Name]),
      JSON.stringify([res, names]));
    res = await page.evaluate(TAB_DRAG_JS, [project2Name, project1Name, 'after']);
    await sleep(300);
    names = await page.evaluate(
      () => [...document.querySelectorAll('#tab-list .tab .name')]
        .map((e) => e.textContent));
    check('dragging a tab down in left mode restores the order',
      res === 'ok'
      && JSON.stringify(names) === JSON.stringify([project1Name, project2Name]),
      JSON.stringify([res, names]));

    res = await page.evaluate(CARD_TO_TAB_JS, ['Alpha', project2Name]);
    const moved = await waitFile(project2Dir, '- Alpha #high');
    let gone = false;
    end = Date.now() + 4000;
    while (Date.now() < end) {
      if (!readTodo(project1Dir).includes('Alpha')) {
        gone = true;
        break;
      }
      await sleep(200);
    }
    check('card dragged onto another tab moves to that project',
      res === 'ok' && moved && gone
      && await page.locator('.tab.active .name').innerText() === project2Name,
      JSON.stringify([res, moved, gone, readTodo(project1Dir).slice(0, 200)]));

    await page.reload();
    await page.waitForSelector('#tabs-toggle', { state: 'visible' });
    check('tabs position left persists after reload',
      await page.evaluate(() => document.body.classList.contains('tabs-left')));
    const activeName = await page.evaluate(
      () => document.querySelector('#tab-list .tab.active .name').textContent);
    await page.locator('#tabs-toggle').click();
    check('tabs toggle collapses the left rail',
      await waitBodyPaddingLeft(page, '0px')
      && await page.evaluate(
        () => document.body.classList.contains('tabs-collapsed'))
      && await waitHidden(page, '#tabs')
      && await page.locator('#tabs-toggle').getAttribute('aria-expanded')
        === 'false',
      await page.evaluate(() => getComputedStyle(document.body).paddingLeft));
    check('collapsed rail shows the active project name',
      await page.locator('#tabs-active-name').isVisible()
      && await page.locator('#tabs-active-name').innerText() === activeName,
      JSON.stringify([await page.locator('#tabs-active-name').innerText(),
        activeName]));
    await page.locator('#tabs-toggle').click();
    check('tabs toggle expands the left rail',
      await waitBodyPaddingLeft(page, '232px')
      && !await page.evaluate(
        () => document.body.classList.contains('tabs-collapsed'))
      && await page.locator('#tabs').isVisible()
      && await page.locator('#tabs-toggle').getAttribute('aria-expanded')
        === 'true');
    await page.locator('#tabs-toggle').click();
    await page.reload();
    await page.waitForSelector('#tabs-toggle', { state: 'visible' });
    check('collapsed rail persists after reload',
      await waitBodyPaddingLeft(page, '0px', 4000)
      && await waitHidden(page, '#tabs')
      && await waitHidden(page, '#tabs-resize')
      && await page.locator('#tabs-active-name').isVisible());
    await page.locator('#tabs-toggle').click();
    check('tabs toggle expands the rail after reload',
      await waitBodyPaddingLeft(page, '232px', 4000)
      && await page.locator('#tabs').isVisible());
    check('tabs resize handle is visible in left tabs mode',
      await page.locator('#tabs-resize').isVisible());
    await dragTabsResize(page, 68);
    check('dragging the resize handle widens the left rail',
      await waitBodyPaddingLeft(page, '300px')
      && Math.abs((await page.locator('#tabs').boundingBox()).width - 300) <= 1);
    await page.reload();
    await page.waitForSelector('#tabs-resize', { state: 'visible' });
    check('rail width persists after reload',
      await waitBodyPaddingLeft(page, '300px'));
    await dragTabsResize(page, 1000);
    check('rail width stops at the maximum',
      await waitBodyPaddingLeft(page, '480px'));
    await dragTabsResize(page, -1000);
    check('rail width stops at the minimum',
      await waitBodyPaddingLeft(page, '160px'));
    await dragTabsResize(page, 72);
    check('rail width returns to the default',
      await waitBodyPaddingLeft(page, '232px'));

    await page.click('#settings-btn');
    await page.waitForSelector('#settings-modal', { state: 'visible' });
    await page.locator('#settings-tab-theme').click();
    await page.waitForSelector('#settings-body .tabs-pos-opt', { state: 'visible' });
    await page.locator('#settings-body .tabs-pos-opt[data-tabs-pos="top"]').click();
    check('tabs position top restores the default layout',
      !await page.evaluate(() => document.body.classList.contains('tabs-left')));
    check('tabs toggle hides in top tabs mode',
      await page.locator('#tabs-toggle').isHidden()
      && await page.locator('#tabs-resize').isHidden());
    const centerAlign = await page.evaluate(
      () => getComputedStyle(document.querySelector('#tab-list .tab .name')).textAlign);
    check('tab name aligns center in top tabs mode', centerAlign === 'center',
      centerAlign);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#settings-modal', { state: 'hidden' });

    // 44. tabs saved as full paths by an older build must fall back to
    // the folder name instead of failing with "invalid project name"
    await page.evaluate((name) => {
      localStorage.setItem('tb-tabs', JSON.stringify([
        { name: 'C:/legacy/folder/' + name, path: 'C:/legacy/folder/' + name },
      ]));
    }, project1Name);
    await page.reload();
    await page.waitForSelector('#tab-list .tab');
    names = await page.evaluate(
      () => [...document.querySelectorAll('#tab-list .tab .name')]
        .map((e) => e.textContent));
    check('legacy path tabs fall back to the folder name',
      JSON.stringify(names) === JSON.stringify([project1Name]),
      JSON.stringify(names));
    const noticeText = await page.evaluate(
      () => {
        const n = document.querySelector('#notice');
        return n.hidden ? '' : n.textContent;
      });
    check('legacy path tab loads without an invalid-name error',
      !noticeText.includes('invalid project name'), noticeText);

    console.log('\n' + passed + '/' + (passed + failed) + ' passed');
    return failed ? 1 : 0;
  } finally {
    if (browser) await browser.close().catch(() => {});
    srv.kill();
    // Cleanup test project dirs
    for (const d of [project1Dir, project2Dir]) {
      fs.rmSync(d, { recursive: true, force: true });
    }
    for (const leftover of ['created-in-test', 'watchtarget', 'brokentarget',
      createdName]) {
      if (!leftover) continue;
      fs.rmSync(path.join(baseDir, leftover), { recursive: true, force: true });
    }
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
