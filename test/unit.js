'use strict';
// Unit tests for the domain library (lib.js): parsing, task actions,
// priority rules, board building — plus structural rules for server.js.
// No server, no browser.
// Run: node test/unit.js
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const lib = require('../lib');

let passed = 0;
let failed = 0;
const pending = [];

function check(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') {
      pending.push(r.then(
        () => { passed++; console.log('PASS ' + name); },
        (err) => { failed++; console.log('FAIL ' + name + ' | ' + err.message); },
      ));
      return;
    }
    passed++;
    console.log('PASS ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + ' | ' + err.message);
  }
}

function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error((msg ? msg + ': ' : '') + 'expected ' + e + ', got ' + a);
  }
}

function throwsHttp(fn, status, msgPart) {
  let err = null;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  if (!err) throw new Error('expected HttpError ' + status + ', nothing thrown');
  if (!(err instanceof lib.HttpError)) throw new Error('expected HttpError, got ' + err);
  if (err.status !== status) {
    throw new Error('expected status ' + status + ', got ' + err.status + ' (' + err.message + ')');
  }
  if (msgPart && !String(err.message).includes(msgPart)) {
    throw new Error('message without "' + msgPart + '": ' + err.message);
  }
}

const CANON = '# Tasks\n\n## Todo\n- Alpha @high\n- Beta\n\n## done\n- Gamma @low\n';

// ---------- parsing ----------

check('parseTodo splits preamble and sections', () => {
  const doc = lib.parseTodo(CANON);
  eq(doc.eol, '\n');
  eq(doc.preamble, ['# Tasks', '']);
  eq(doc.sections.map((s) => s.name), ['Todo', 'done']);
  eq(doc.sections[0].lines, ['- Alpha @high', '- Beta', '']);
});

check('parseTodo folds a repeated heading into the first section', () => {
  const doc = lib.parseTodo('# T\n\n## Todo\n- a\n\n## todo\n- b\n');
  eq(doc.sections.length, 1);
  eq(doc.sections[0].lines.filter((l) => l.startsWith('- ')), ['- a', '- b']);
});

check('parseTodo keeps CRLF as the document eol', () => {
  const doc = lib.parseTodo('# T\r\n\r\n## Todo\r\n- a\r\n');
  eq(doc.eol, '\r\n');
  eq(doc.sections[0].lines, ['- a', '']);
});

check('findSection matches names case-insensitively', () => {
  const doc = lib.parseTodo(CANON);
  eq(lib.findSection(doc, 'done').name, 'done');
  eq(lib.findSection(doc, 'DONE').name, 'done');
  eq(lib.findSection(doc, '  todo  ').name, 'Todo');
  eq(lib.findSection(doc, 'missing'), null);
  eq(lib.findSection(doc, null), null);
  eq(lib.findSection(doc, '   '), null);
});

check('tasksOf and taskText read plain and legacy checkbox lines', () => {
  const doc = lib.parseTodo('# T\n\n## S\n- plain\n- [x] checked\n');
  const tasks = lib.tasksOf(doc.sections[0]);
  eq(tasks.length, 2);
  eq(lib.taskText(doc.sections[0].lines[tasks[0].line]), 'plain');
  eq(lib.taskText(doc.sections[0].lines[tasks[1].line]), 'checked');
});

check('plainTask drops a legacy checkbox and trailing spaces', () => {
  eq(lib.plainTask('- [ ] keep me'), '- keep me');
  eq(lib.plainTask('- [x] done thing   '), '- done thing');
  eq(lib.plainTask('- already plain'), '- already plain');
});

check('extractTags finds tags or returns an empty list', () => {
  eq(lib.extractTags('do it @a @b:1'), ['@a', '@b:1']);
  eq(lib.extractTags('no tags here'), []);
});

// ---------- priorities ----------

check('prioRank ranks tags and ignores lookalikes', () => {
  eq(lib.prioRank('x @high'), 0);
  eq(lib.prioRank('x @MID'), 1);
  eq(lib.prioRank('x @medium'), 1);
  eq(lib.prioRank('x @low'), 2);
  eq(lib.prioRank('no tag'), 3);
  eq(lib.prioRank('x @higher'), 3);
  eq(lib.prioRank('x @mid.'), 3);
});

check('cyclePrio walks none -> low -> mid -> high -> none', () => {
  eq(lib.cyclePrio('Alpha'), 'Alpha @low');
  eq(lib.cyclePrio('Alpha @low'), 'Alpha @mid');
  eq(lib.cyclePrio('Alpha @mid'), 'Alpha @high');
  eq(lib.cyclePrio('Alpha @high'), 'Alpha');
  eq(lib.cyclePrio('@high'), '');
});

check('cyclePrio treats legacy @medium as @mid', () => {
  eq(lib.cyclePrio('Alpha @medium'), 'Alpha @high');
});

check('cyclePrio normalizes only the cut, not the whole text', () => {
  eq(lib.cyclePrio('a  b'), 'a  b @low');
  eq(lib.cyclePrio('a  @low  b'), 'a b @mid');
});

check('sortSectionByPriority orders tasks high to none, stable within a rank', () => {
  const sec = {
    lines: ['- none1', '- l1 @low', '- h1 @high', '- m1 @mid', '- l2 @low', 'note'],
  };
  lib.sortSectionByPriority(sec);
  eq(sec.lines, [
    '- h1 @high', '- m1 @mid', '- l1 @low', '- l2 @low', '- none1', 'note',
  ]);
});

// ---------- document structure ----------

check('addSection appends with a blank line after the previous section', () => {
  const doc = lib.parseTodo(CANON);
  const sec = lib.addSection(doc, 'Fresh');
  eq(sec.lines, ['']);
  eq(doc.sections.length, 3);
  eq(doc.sections[1].lines[doc.sections[1].lines.length - 1], '');
});

check('addSection puts a canonical section before the next canonical one', () => {
  const doc = lib.parseTodo(
    '# T\n\n## Todo\n- a\n\n## Stash\n- b\n');
  lib.addSection(doc, 'Done');
  const names = doc.sections.map((s) => s.name);
  eq(names, ['Todo', 'Done', 'Stash']);
  const out = lib.serialize(doc);
  eq(out.indexOf('## Done') < out.indexOf('## Stash'), true);
});

check('addSection appends a custom section after Stash', () => {
  const doc = lib.parseTodo(
    '# T\n\n## Todo\n- a\n\n## Stash\n- b\n');
  lib.addSection(doc, 'Review');
  eq(doc.sections.map((s) => s.name), ['Todo', 'Stash', 'Review']);
});

check('insertLineFor places tasks by ordinal, then after the last task', () => {
  const section = { lines: ['- a', '', '- b'] };
  const tasks = [{ line: 0 }, { line: 2 }];
  eq(lib.insertLineFor(section, 0, tasks), 0);
  eq(lib.insertLineFor(section, 1, tasks), 2);
  eq(lib.insertLineFor(section, 2, tasks), 3);
});

check('insertLineFor in a task-less section follows the last note', () => {
  eq(lib.insertLineFor({ lines: ['note', ''] }, 0, []), 1);
  eq(lib.insertLineFor({ lines: ['', ''] }, 0, []), 0);
});

check('serialize round-trips a parsed document', () => {
  eq(lib.serialize(lib.parseTodo(CANON)), CANON);
});

check('serialize keeps the CRLF line endings', () => {
  const text = lib.serialize(lib.parseTodo('# T\r\n\r\n## S\r\n- a\r\n'));
  eq(text, '# T\r\n\r\n## S\r\n- a\r\n');
  if (text.replace(/\r\n/g, '').includes('\n')) throw new Error('bare LF survived');
});

check('revOf hashes content, null as empty string', () => {
  const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
  eq(lib.revOf(null), sha256(''));
  eq(lib.revOf('body'), sha256('body'));
  eq(lib.revOf('body').length, 64);
  if (lib.revOf('a') === lib.revOf('b')) throw new Error('distinct content, same rev');
});

check('buildBoard exposes tasks with done state from the section', () => {
  const b = lib.buildBoard('C:/p', CANON);
  eq(b.exists, true);
  eq(b.sections.map((s) => s.name), ['Todo', 'done']);
  eq(b.sections[0].tasks, [
    { index: 0, text: 'Alpha @high', done: false, tags: ['@high'] },
    { index: 1, text: 'Beta', done: false, tags: [] },
  ]);
  eq(b.sections[1].tasks, [
    { index: 0, text: 'Gamma @low', done: true, tags: ['@low'] },
  ]);
});

check('buildBoard for a missing file has no sections', () => {
  const b = lib.buildBoard('C:/p', null);
  eq(b.exists, false);
  eq(b.sections, []);
});

// ---------- actions ----------

check('add appends to the named section, creating it when missing', () => {
  const doc = lib.parseTodo(CANON);
  lib.applyAction(doc, { action: 'add', section: 'Todo', text: 'New one' });
  eq(doc.sections[0].lines[0], '- New one');
  eq(doc.sections[0].lines.slice(1), ['- Alpha @high', '- Beta', '']);
  lib.applyAction(doc, { action: 'add', section: 'Fresh', text: 'Brand new' });
  eq(doc.sections[2].name, 'Fresh');
  eq(doc.sections[2].lines[0], '- Brand new');
  eq(doc.sections[2].lines.slice(1), ['']);
  lib.applyAction(doc, { action: 'add', section: 'DONE', text: 'To done' });
  eq(doc.sections[1].lines[0], '- To done');
  eq(doc.sections[1].lines.slice(1), ['- Gamma @low', '']);
});

check('add refuses a newline or an empty section name', () => {
  const doc = lib.parseTodo(CANON);
  throwsHttp(() => lib.applyAction(
    doc, { action: 'add', section: 'X\n## Injected', text: 't' }), 400, 'single line');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'add', section: '', text: 't' }), 400, 'required');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'add', section: 'Todo', text: '  ' }), 400, 'text required');
});

check('edit rewrites the task line and drops a legacy checkbox', () => {
  const doc = lib.parseTodo('# T\n\n## S\n- [x] old\n- keep\n');
  lib.applyAction(doc, { action: 'edit', section: 'S', index: 0, text: 'new' });
  eq(doc.sections[0].lines[0], '- new');
  lib.applyAction(doc, { action: 'edit', section: 'S', index: 1, text: 'renamed' });
  eq(doc.sections[0].lines[1], '- renamed');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'edit', section: 'S', index: 0, text: 'a\nb' }), 400, 'single line');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'edit', section: 'S', index: 9, text: 'x' }), 400, 'task not found');
});

check('edit strips legacy @created and @edited tags', () => {
  const doc = lib.parseTodo(
    '# T\n\n## S\n- task @created:2020-01-01T00:00:00.000Z @edited:2020-02-02T00:00:00.000Z\n');
  lib.applyAction(doc, { action: 'edit', section: 'S', index: 0, text: 'task' });
  eq(doc.sections[0].lines[0], '- task');
});

check('task text rejects a carriage return', () => {
  const doc = lib.parseTodo('# T\n\n## S\n- x\n');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'edit', section: 'S', index: 0, text: 'a\rb' }), 400, 'single line');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'add', section: 'S', text: 'a\rb' }), 400, 'single line');
});

check('delete removes exactly the indexed task', () => {
  const doc = lib.parseTodo(CANON);
  lib.applyAction(doc, { action: 'delete', section: 'Todo', index: 1 });
  eq(doc.sections[0].lines, ['- Alpha @high', '']);
  throwsHttp(() => lib.applyAction(
    doc, { action: 'delete', section: 'Todo', index: 5 }), 400, 'task not found');
  throwsHttp(() => lib.applyAction(
    doc, { action: 'delete', section: 'Nope', index: 0 }), 400, 'section not found');
});

check('move creates a missing target section', () => {
  const doc = lib.parseTodo('# Tasks\n\n## Todo\n- One\n- Two\n');
  lib.applyAction(doc, { action: 'move',
    from: { section: 'Todo', index: 1 },
    to: { section: 'Review', index: 0 } });
  const review = lib.findSection(doc, 'Review');
  eq(review !== null, true, 'Review section created');
  eq(lib.taskText(review.lines[0]), 'Two', 'task moved as plain line');
  eq(lib.serialize(doc).includes('## Review\n- Two'), true, 'Review heading present');
});

check('move transfers a task across sections and plainifies it', () => {
  const bad = lib.parseTodo('# T\n\n## A\n- x\n\n## B\n- keep\n');
  throwsHttp(() => lib.applyAction(bad, {
    action: 'move',
    from: { section: 'A', index: 0 },
    to: { section: 'B', index: 99 },
  }), 400, 'to.index out of range');
  const doc = lib.parseTodo('# T\n\n## A\n- [x] done thing\n\n## B\n- keep\n');
  lib.applyAction(doc, {
    action: 'move',
    from: { section: 'A', index: 0 },
    to: { section: 'B', index: 1 },
  });
  eq(doc.sections[1].lines, ['- keep', '- done thing', '']);
});

check('priority cycles the clicked task in place', () => {
  const doc = lib.parseTodo(CANON);
  lib.applyAction(doc, { action: 'priority', section: 'Todo', index: 1 });
  eq(doc.sections[0].lines[1], '- Beta @low');
  lib.applyAction(doc, { action: 'priority', section: 'Todo', index: 0 });
  eq(doc.sections[0].lines[0], '- Alpha');
});

check('sort orders the section by priority rank', () => {
  const doc = lib.parseTodo('# T\n\n## S\n- plain\n- x @high\n');
  lib.applyAction(doc, { action: 'sort', section: 'S' });
  eq(doc.sections[0].lines, ['- x @high', '- plain', '']);
});

check('clear drops task lines but keeps notes and the section', () => {
  const doc = lib.parseTodo('# T\n\n## S\n- a\nnote\n- b\n');
  lib.applyAction(doc, { action: 'clear', section: 'S' });
  eq(doc.sections[0].lines, ['note', '']);
  const empty = lib.parseTodo('# T\n\n## S\n- a\n');
  lib.applyAction(empty, { action: 'clear', section: 'S' });
  eq(empty.sections[0].lines, ['']);
});

check('clear keeps cards tagged @loop', () => {
  const doc = lib.parseTodo(
    '# T\n\n## Done\n- one\n- daily report @loop\n- two @LOOP\n- three @looped\n');
  lib.applyAction(doc, { action: 'clear', section: 'Done' });
  eq(doc.sections[0].lines,
    ['- daily report @loop', '- two @LOOP', '']);
});

check('unknown action is rejected', () => {
  const doc = lib.parseTodo(CANON);
  throwsHttp(() => lib.applyAction(doc, { action: 'nope' }), 400, 'unknown action');
});

// ---------- transaction: writeAtomic + mutate ----------

function tmpDir() {
  return fs.mkdtempSync(path.join(require('os').tmpdir(), 'tb-unit-'));
}

check('writeAtomic swaps in a temp file via rename and leaves no debris', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'TODO.md');
  const renames = [];
  const realRename = fs.renameSync;
  fs.renameSync = (a, b) => { renames.push([a, b]); return realRename(a, b); };
  try {
    lib.writeAtomic(file, CANON);
  } finally {
    fs.renameSync = realRename;
  }
  eq(fs.readFileSync(file, 'utf8'), CANON);
  eq(renames.length, 1);
  eq(renames[0][1], file);
  eq(fs.readdirSync(dir), ['TODO.md']);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('mutate applies the action, writes the file and returns the board', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'TODO.md'), CANON, 'utf8');
  const { text, board } = lib.mutate(
    dir, { action: 'add', section: 'Todo', text: 'New one' });
  eq(fs.readFileSync(path.join(dir, 'TODO.md'), 'utf8'), text);
  eq(board.exists, true);
  eq(board.sections[0].tasks.some((t) => t.text.startsWith('New one')), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('mutate creates the canonical board when the file is missing', () => {
  const dir = tmpDir();
  const { board } = lib.mutate(
    dir, { action: 'add', section: 'Todo', text: 'First' });
  eq(board.exists, true);
  eq(board.sections.map((s) => s.name),
    ['Todo', 'In Progress', 'Done', 'Stash']);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('mutate refuses a stale rev with 409 and leaves the file alone', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'TODO.md');
  fs.writeFileSync(file, CANON, 'utf8');
  throwsHttp(() => lib.mutate(
    dir, { rev: 'stale-rev', action: 'add', section: 'Todo', text: 'x' }),
    409, 'stale board');
  eq(fs.readFileSync(file, 'utf8'), CANON);
  fs.rmSync(dir, { recursive: true, force: true });
});

check('mutate re-reads before writing: a change in the window aborts', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'TODO.md');
  fs.writeFileSync(file, CANON, 'utf8');
  const realRead = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(file)) {
      reads++;
      if (reads === 2) return CANON + '- external save @low\n';
    }
    return realRead.call(fs, p, ...rest);
  };
  try {
    throwsHttp(() => lib.mutate(
      dir, { action: 'add', section: 'Todo', text: 'Mine' }),
      409, 'stale board');
  } finally {
    fs.readFileSync = realRead;
  }
  eq(fs.readFileSync(file, 'utf8'), CANON);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- input guards ----------

check('requireSectionName rejects newlines and non-strings', () => {
  eq(lib.requireSectionName('Fine', 'section'), 'Fine');
  throwsHttp(() => lib.requireSectionName('X\n## Y', 'section'), 400, 'single line');
  throwsHttp(() => lib.requireSectionName(undefined, 'section'), 400, 'required');
});

check('requireInt demands a non-negative integer', () => {
  eq(lib.requireInt('2', 'index'), 2);
  eq(lib.requireInt(0, 'index'), 0);
  throwsHttp(() => lib.requireInt('x', 'index'), 400, 'index must be');
  throwsHttp(() => lib.requireInt(-1, 'index'), 400, 'index must be');
  throwsHttp(() => lib.requireInt(1.5, 'index'), 400, 'index must be');
});

// ---------- golden grammar fixtures ----------

// The same manifest drives test/skill.py: one grammar contract for the
// server and the skill script.
const grammar = require('./fixtures/grammar.json');

for (const c of grammar.cases) {
  check('grammar fixture: ' + c.name, () => {
    const got = lib.buildBoard('C:/p', c.md).sections.map((s) => ({
      name: s.name,
      tasks: s.tasks.map((t) => ({ text: t.text, done: t.done, tags: t.tags })),
    }));
    eq(got, c.sections);
  });
}

// ---------- structural rule: no blocking fs on request paths ----------

// statSync/readdirSync/existsSync on a request path would freeze the whole
// event loop for as long as one slow share takes — folder and drive probes
// must stay async (fs.promises).
check('server request paths use no sync directory fs', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const bad = src.match(/\b(stat|readdir|exists)Sync\s*\(/g);
  eq(bad, null, 'blocking fs calls in server.js');
});

// The watcher's error event used to be swallowed: a dead handle kept being
// reported as live by /api/state. Both failure points must log through
// logError (which also feeds /api/state), and no empty handler may return.
check('server logs watcher failures instead of swallowing them', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes("on('error', () => {})"), false, 'swallowed watcher error');
  const logged = src.match(/logError\('watch'/g) || [];
  eq(logged.length >= 1, true, 'watcher failures must call logError');
  eq(src.includes('retryWatch('), true, 'watcher failures should retry');
});

// The restart route is a state-changing call: it must pass the same Origin
// and JSON guards as the board API, and the replacement must outlive this
// process (detached) while it waits for the port.
check('server restart endpoint is guarded and spawns a detached copy', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes("url.pathname === '/api/restart'"), true, 'restart route missing');
  eq(src.includes('assertMutationRequest(req)'), true, 'mutation guards missing');
  eq(src.includes('detached: true'), true, 'detached child missing');
  eq(src.includes('TB_RESTART_WAIT'), true, 'port wait flag missing');
});

// LAN access is opt-in: the default bind stays loopback, the toggle lives in
// the user config, and the Host/Origin allow-list grows only when it is on.
check('server opens the LAN only when the setting is on', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes('USER_CONFIG.lanAccess === true'), true, 'lanAccess setting missing');
  eq(src.includes("LAN_ACCESS ? '0.0.0.0' : '127.0.0.1'"), true, 'bind host must follow the setting');
  eq(src.includes('lanUrls'), true, 'settings API must expose LAN addresses');
  eq(src.includes('function isAllowedOrigin'), true, 'origin guard missing');
  eq(src.includes('function allowedHostNames'), true, 'host allow-list missing');
});

// Remote devices open the board in read/manage-tasks mode but must not see
// or use server-admin controls (base dir, PIN, LAN toggle, restart).
check('remote devices cannot access server-admin settings', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  eq(server.includes('remote: !isLoopbackRequest(req)'), true, 'config must report remote flag');
  eq(server.includes('server settings cannot be changed from a remote device'), true, 'config POST must reject remote');
  eq(server.includes('server cannot be restarted from a remote device'), true, 'restart must reject remote');
  eq(app.includes('Server settings are available only on the local machine.'), true, 'remote settings notice missing');
  // The four admin controls must be absent from the remote branch.
  const remoteBranch = app.split('Server settings are available only on the local machine.')[1] || '';
  const beforeReturn = remoteBranch.split('return;')[0];
  eq(beforeReturn.includes('base-dir'), false, 'remote branch must not render base dir');
  eq(beforeReturn.includes('pin-code'), false, 'remote branch must not render PIN field');
  eq(beforeReturn.includes('lan-access'), false, 'remote branch must not render LAN toggle');
  eq(beforeReturn.includes('settings-restart'), false, 'remote branch must not render restart button');
});

check('server exposes CLI flags and a version constant', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(/const VERSION = '\d+\.\d+\.\d+'/.test(src), true, 'VERSION constant missing');
  eq(src.includes('function parseCliFlags'), true, 'flag parser missing');
  for (const flag of ['--port', '--dir', '--lan', '--log', '--version']) {
    eq(src.includes(`'${flag}'`), true, `flag ${flag} missing`);
  }
  eq(src.includes('process.argv.slice(2)'), true, 'argv not read');
  eq(src.includes('unknown flag'), true, 'unknown flag must be refused');
  eq(src.includes('TASK_BOARD_CONFIG_DIR'), true, 'config dir override missing');
  eq(src.includes('const PORT_FROM_CLI'), true, 'CLI port source missing');
  eq(src.includes('const PORT_LOCKED'), true, 'port lock missing');
});

check('a locked port is reported and never written back', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes('portLocked: PORT_LOCKED'), true, 'config API must report portLocked');
  eq(src.includes('savedPort: PORT_LOCKED ? PORT : configuredPort'), true, 'savedPort must respect the lock');
  eq(src.includes('version: VERSION'), true, 'config API must report the version');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  eq(app.includes('portLocked: res.portLocked === true'), true, 'UI must read portLocked');
  eq(app.includes('The --port command-line flag locks this setting.'), true, 'locked hint missing');
  eq(app.includes("${portLocked ? 'disabled' : ''}"), true, 'locked port field must be disabled');
});

check('config POST reads port from body and saves it', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes('let port = PORT;'), true, 'port must default to current port');
  eq(src.includes('if (body.port !== undefined && !PORT_LOCKED) {'), true,
    'locked port must be ignored');
  eq(src.includes("port = typeof body.port === 'number' ? parsePort(body.port) : 0;"), true,
    'port must come from body.port as a number');
  eq(src.includes("if (port === 0) throw new HttpError(400, 'port must be an integer from 1 to 65535');"),
    true, 'invalid port must be rejected');
  eq(src.includes('if (body.port !== undefined && !PORT_LOCKED) configuredPort = port;'), true,
    'configuredPort must track saved port');
  eq(src.includes('patch.port = port;'), true, 'saved port must go into config');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  eq(app.includes('if (portInput && !portInput.disabled)') && app.includes('payload.port = port;'),
    true, 'client must send port when input enabled');
});

check('base directory precedence is CLI, env, config, default', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes('CLI.dir ? path.resolve(expandUser(CLI.dir)) : resolveBaseDir(USER_CONFIG)'),
    true, 'CLI dir must win');
  eq(src.includes('const envDir = process.env.TODO_BASE_DIR;'), true, 'env dir missing');
  eq(src.includes('USER_CONFIG.lanAccess === true || CLI.lan === true'), true, 'CLI lan must add to the setting');
});

check('log file support is wired end to end', () => {
  const log = fs.readFileSync(path.join(__dirname, '..', 'log.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  eq(log.includes('function open'), true, 'log open missing');
  eq(log.includes('function write'), true, 'log write missing');
  eq(log.includes('function clear'), true, 'log clear missing');
  eq(log.includes("endsWith('.log')"), true, 'clear must touch log files only');
  eq(log.includes('path.join(base, \'log\')'), true, 'log directory missing');
  eq(server.includes('if (CLI.log)'), true, '--log must open the log');
  eq(server.includes('filelog.write(kind'), true, 'errors must reach the log');
  eq(server.includes('filelog.write(`Task Board:'), true, 'addresses must reach the log');
  eq(server.includes("url.pathname === '/api/logs/clear'"), true, 'clear route missing');
  eq(server.includes('logs can be cleared only on the local machine'), true, 'clear must be local only');
  eq(server.includes('{ ok: true, deleted: cleared.deleted }'), true, 'clear must report a count');
  eq(app.includes('settings-clear-logs'), true, 'settings button missing');
  eq(app.includes("api('/api/logs/clear'"), true, 'button must call the endpoint');
});

check('static serving answers with an ETag and honours If-None-Match', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(src.includes("const CSP = \"default-src 'self'"), true, 'CSP missing');
  eq(src.includes("res.setHeader('X-Content-Type-Options', 'nosniff')"), true, 'nosniff missing');
  eq(src.includes("res.setHeader('X-Frame-Options', 'DENY')"), true, 'frame options missing');
  eq(src.includes("res.setHeader('Content-Security-Policy', CSP)"), true, 'CSP not sent');
  eq(src.includes("res.setHeader('ETag', etag)"), true, 'ETag missing');
  eq(src.includes("req.headers['if-none-match'] === etag"), true, 'If-None-Match check missing');
  eq(src.includes('res.writeHead(304)'), true, '304 branch missing');
  eq(src.includes("'Cache-Control', 'private, must-revalidate'"), true, 'cache header missing');
  eq(src.includes('crypto.createHash(\'sha256\').update(buf)'), true, 'ETag must be a sha256');
  eq(src.split('serveStatic(url.pathname, res, req)').length - 1, 2, 'both static calls need req');
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib.js'), 'utf8');
  eq(lib.includes("createHash('sha256')"), true, 'rev must hash with sha256');
  eq(lib.includes("createHash('sha1')"), false, 'sha1 must be gone');
});

check('PWA assets are registered as static routes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.webmanifest'), 'utf8'));
  eq(src.includes("'/manifest.webmanifest'"), true, 'manifest route missing');
  eq(src.includes("'/icon-192.png'"), true, 'icon-192 route missing');
  eq(src.includes("'/icon-512.png'"), true, 'icon-512 route missing');
  eq(src.includes('application/manifest+json'), true, 'manifest content type missing');
  eq(html.includes('<link rel="manifest" href="/manifest.webmanifest">'), true, 'manifest link missing');
  eq(html.includes('<meta name="theme-color"'), true, 'theme-color missing');
  eq(manifest.icons.length, 2, 'manifest must list both icons');
  for (const icon of ['icon-192.png', 'icon-512.png']) {
    eq(fs.existsSync(path.join(__dirname, '..', icon)), true, icon + ' missing');
  }
  eq(fs.existsSync(path.join(__dirname, '..', 'scripts', 'generate-icon.py')), true,
    'icon generator missing');
});

check('desktop shortcut is wired with local-only guards', () => {
  const shortcut = fs.readFileSync(path.join(__dirname, '..', 'shortcut.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  eq(shortcut.includes('function createDesktopShortcut'), true, 'shortcut entry missing');
  eq(shortcut.includes('WScript.Shell'), true, 'windows shortcut missing');
  eq(shortcut.includes('.desktop'), true, 'linux shortcut missing');
  eq(shortcut.includes('UserChoice'), true, 'default browser lookup missing');
  eq(server.includes('/api/pick-folder'), false, 'pick route must be gone');
  eq(server.includes("url.pathname === '/api/desktop-shortcut'"), true, 'shortcut route missing');
  eq(server.includes('desktop shortcut is available only on the local machine'), true,
    'shortcut must be local only');
  eq(app.includes('id="base-dir"'), false, 'projects directory must be read-only');
  eq(app.includes('<code>${esc(baseDir)}</code>'), true, 'current directory must be rendered');
  eq(app.includes('settings-desktop-shortcut'), true, 'shortcut button missing');
  eq(app.includes('webkitdirectory'), false, 'the browser folder hack must be gone');
});

check('state reports the app, the footer shows the version and the base dir is probed by writing', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'todo.css'), 'utf8');
  eq(server.includes("app: 'task-board'"), true, 'state app marker missing');
  eq(server.includes('version: VERSION'), true, 'state version missing');
  eq(server.includes('fs.promises.access(absDir'), false, 'access() check must be replaced');
  eq(app.includes('settings-footer-version'), true, 'footer version element missing');
  eq(app.includes('Task Board v'), true, 'footer version text missing');
  eq(app.includes('version: res.version'), true, 'settingsView must keep the version');
  eq(css.includes('.settings-footer-version'), true, 'footer version style missing');
});

check('compareVersions helper compares dotted versions', () => {
  const lib = require('../lib');
  eq(lib.compareVersions('1.0.0', '1.0.0'), 0, 'equal versions');
  eq(lib.compareVersions('1.0.0', '1.0.1'), -1, 'older version');
  eq(lib.compareVersions('1.0.1', '1.0.0'), 1, 'newer version');
  eq(lib.compareVersions('1.0.0', 'v1.0.0'), 0, 'v-prefix ignored');
  eq(lib.compareVersions('1.0', '1.0.0'), 0, 'missing patch treated as 0');
  eq(lib.compareVersions('1.0.0', '1.0.0-alpha'), 0, 'non-numeric suffix treated as 0');
});

check('about settings tab exists and has required elements', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  eq(app.includes("{ id: 'about', label: 'About' }"), true, 'about tab missing in SETTINGS_TABS');
  eq(app.includes('renderAbout'), true, 'renderAbout function missing');
  eq(app.includes('settings-tab-') && app.includes('t.id'), true, 'settings tab id template missing');
  eq(app.includes('about-repo-link'), true, 'about repo link missing');
  eq(app.includes('about-update-btn'), true, 'about update button missing');
  eq(app.includes('/api/update'), true, 'update endpoint call missing');
  eq(app.includes('about-check-updates'), true, 'about check updates button missing');
  eq(app.includes('/api/update/check'), true, 'check endpoint call missing');
  eq(app.includes('api.github.com'), false, 'client must not call GitHub directly');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  eq(server.includes("url.pathname === '/api/update/check'"), true, 'check route missing');
  eq(server.includes('update.checkForUpdate()'), true, 'check route must call update.checkForUpdate');
  eq(app.includes('https://github.com/Rocaccel/agent-task-board'), true, 'GitHub repo URL missing');
  eq(app.includes('about-check-status'), true, 'check updates status element missing');
});

check('about tab markup stays outside the Update button handler', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const start = app.indexOf('function renderAbout');
  const end = app.indexOf('\n  }', start);
  const body = app.slice(start, end + 4);
  eq(body.includes("<button id=\"about-check-updates\""), true, 'check button missing from About markup');
  eq(body.includes('id="about-check-status"'), true, 'check status element missing from About markup');
  eq(body.includes('<button id="about-update-btn"'), true, 'update button missing from About markup');
  const checkLine = app.indexOf('const checkBtn = $(\'#about-check-updates\');');
  const updateLine = app.indexOf("updateBtn.textContent = 'Update';");
  eq(checkLine > updateLine, true, 'check handler must follow the Update handler');
  eq(body.split('<div class="setting-row">').length - 1, 4, 'About should hold Version, Repository, Update and Check rows');
});

check('update check reports the latest version without applying it', async () => {
  const kitPath = require.resolve('update-kit');
  const updatePath = require.resolve('../update.js');
  const origKit = require.cache[kitPath];
  const origUpdate = require.cache[updatePath];
  let next = { kind: 'up-to-date', current: '1.2.3' };
  let seenConfig = null;
  require.cache[kitPath] = {
    id: kitPath,
    filename: kitPath,
    loaded: true,
    exports: {
      UpdateKit: class {
        constructor(cfg) {
          seenConfig = cfg;
        }
        async checkUpdate() {
          if (next instanceof Error) throw next;
          return next;
        }
      },
    },
  };
  delete require.cache[updatePath];
  const upd = require('../update.js');
  try {
    let r = await upd.checkForUpdate();
    eq(seenConfig.sources[0].type, 'github', 'kit must use the GitHub source');
    eq(seenConfig.sources[0].repo, 'agent-task-board', 'kit must point at this repository');
    eq(r.status, 'up-to-date', 'up-to-date mapping');
    eq(r.message, 'You have the latest version.', 'up-to-date message');

    next = {
      kind: 'available',
      current: '1.0.0',
      latest: '9.9.9',
      releaseUrl: 'https://github.com/Rocaccel/agent-task-board/releases/tag/v9.9.9',
    };
    r = await upd.checkForUpdate();
    eq(r.status, 'update-available', 'update-available mapping');
    eq(r.latest, '9.9.9', 'latest version passed through');
    eq(r.url, 'https://github.com/Rocaccel/agent-task-board/releases/tag/v9.9.9', 'release url passed through');

    next = { kind: 'unknown', reason: 'no network' };
    r = await upd.checkForUpdate();
    eq(r.status, 'error', 'unknown mapping');
    eq(r.message, 'no network', 'unknown reason message');

    next = new Error('net down');
    r = await upd.checkForUpdate();
    eq(r.status, 'error', 'thrown error mapping');
    eq(r.message, 'net down', 'thrown error message');
  } finally {
    if (origKit) require.cache[kitPath] = origKit;
    else delete require.cache[kitPath];
    if (origUpdate) require.cache[updatePath] = origUpdate;
    else delete require.cache[updatePath];
  }
});

check('search replaces the stats chips', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'todo.css'), 'utf8');
  eq(html.includes('id="search"'), true, 'search input missing');
  eq(html.includes('id="search-count"'), true, 'search count missing');
  eq(html.includes('id="search-clear"'), true, 'search clear missing');
  eq(html.includes('id="stats"'), false, 'stats chips must be gone');
  eq(app.includes('function highlightSearchResults'), true, 'highlight missing');
  eq(app.includes('function clearSearchHighlight'), true, 'clear highlight missing');
  eq(app.includes('renderStats'), false, 'renderStats must be gone');
  eq(app.includes('statsEl'), false, 'statsEl must be gone');
  eq(app.includes("classList.add('search-hit')"), true, 'search-hit class missing');
  eq(css.includes('#search-wrap'), true, 'search styles missing');
  eq(css.includes('.task.search-hit'), true, 'hit styles missing');
  eq(css.includes('#stats'), false, 'stats styles must be gone');
});

check('task modal replaces the inline add and edit forms', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'todo.css'), 'utf8');
  eq(html.includes('id="task-modal"'), true, 'task modal missing');
  eq(html.includes('id="task-text"'), true, 'task field missing');
  eq(html.includes('id="task-chips"'), true, 'tag chips missing');
  eq(html.includes('id="task-add"'), true, 'submit button missing');
  eq(html.includes('id="task-cancel"'), true, 'cancel button missing');
  eq(html.includes('data-prio="high"'), true, 'priority chips missing');
  eq(html.includes('data-loop'), true, 'loop chip missing');
  eq(app.includes('function openTaskModal'), true, 'openTaskModal missing');
  eq(app.includes('function openEditTaskModal'), true, 'openEditTaskModal missing');
  eq(app.includes('function closeTaskModal'), true, 'closeTaskModal missing');
  eq(app.includes('function submitTask'), true, 'submitTask missing');
  eq(app.includes('function syncTaskChips'), true, 'syncTaskChips missing');
  eq(app.includes('function fitTaskText'), true, 'fitTaskText missing');
  eq(app.includes("querySelector('#task-modal:not([hidden])')"), true,
    'input window must watch the modal');
  eq(app.includes('startEdit'), false, 'inline editor must be gone');
  eq(app.includes('submitAdd'), false, 'inline add form must be gone');
  eq(app.includes("form class=\"add\""), false, 'add form markup must be gone');
  eq(css.includes('#task-form'), true, 'form styles missing');
  eq(css.includes('#task-text'), true, 'field styles missing');
  eq(css.includes('.tag-chips'), true, 'chip styles missing');
  eq(css.includes('textarea.edit'), false, 'inline editor styles must be gone');
});

check('project tabs get a left rail with collapse, width drag and cross-project moves', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'todo.css'), 'utf8');
  eq(html.includes('id="tabs-resize"'), true, 'resize handle missing');
  eq(html.includes('id="tabs-toggle"'), true, 'collapse toggle missing');
  eq(html.includes('id="tabs-active-name"'), true, 'active name span missing');
  eq(app.includes('function applyTabsPos'), true, 'applyTabsPos missing');
  eq(app.includes('function applyTabsCollapsed'), true, 'applyTabsCollapsed missing');
  eq(app.includes('function applyTabsWidth'), true, 'applyTabsWidth missing');
  eq(app.includes('crossMove'), true, 'cross-project move missing');
  eq(app.includes('tb-tabs-position'), true, 'position not persisted');
  eq(app.includes('tb-tabs-collapsed'), true, 'collapse not persisted');
  eq(app.includes('tb-tabs-width'), true, 'width not persisted');
  eq(app.includes('data-tabs-pos'), true, 'settings picker missing');
  eq(css.includes('body.tabs-left'), true, 'left rail styles missing');
  eq(css.includes('tabs-collapsed'), true, 'collapsed styles missing');
  eq(css.includes('#tabs-resize'), true, 'resize styles missing');
});

check('update endpoint maps update-kit results by kind', async () => {
  const kitPath = require.resolve('update-kit');
  const updatePath = require.resolve('../update.js');
  const origKit = require.cache[kitPath];
  const origUpdate = require.cache[updatePath];
  let next = { kind: 'up-to-date', current: '1.2.3' };
  require.cache[kitPath] = {
    id: kitPath,
    filename: kitPath,
    loaded: true,
    exports: {
      UpdateKit: class {
        async autoUpdate() {
          if (next instanceof Error) throw next;
          return next;
        }
      },
    },
  };
  delete require.cache[updatePath];
  const upd = require('../update.js');
  try {
    let r = await upd.checkAndApplyUpdate();
    eq(r.status, 'up-to-date', 'up-to-date mapping');
    eq(r.message, 'Already up to date', 'up-to-date message');

    next = { kind: 'success', fromVersion: '1.0.0', toVersion: '1.1.0', postAction: null };
    r = await upd.checkAndApplyUpdate();
    eq(r.status, 'updated', 'success mapping');
    eq(r.message, 'Updated to version 1.1.0', 'success message');

    next = { kind: 'failed', error: new Error('boom'), rollbackSucceeded: false };
    r = await upd.checkAndApplyUpdate();
    eq(r.status, 'error', 'failed mapping');
    eq(r.message, 'boom', 'failed message');

    next = { kind: 'needs-restart', message: 'Restart the server to finish' };
    r = await upd.checkAndApplyUpdate();
    eq(r.status, 'error', 'needs-restart mapping');
    eq(r.message, 'Restart the server to finish', 'needs-restart message');

    next = new Error('net down');
    r = await upd.checkAndApplyUpdate();
    eq(r.status, 'error', 'thrown error mapping');
    eq(r.message, 'net down', 'thrown error message');
  } finally {
    if (origKit) require.cache[kitPath] = origKit;
    else delete require.cache[kitPath];
    if (origUpdate) require.cache[updatePath] = origUpdate;
    else delete require.cache[updatePath];
  }
});

check('update detects npm install and builds the github delegate plan', () => {
  const upd = require('../update.js');
  const globalPath = 'C:/npm/bin/node_modules/@rocaccel/agent-task-board/server.js';
  const npm = upd.detectNpmInstall(globalPath, 'C:/npm/bin');
  eq(npm && npm.channel, 'npm-global', 'global path must detect npm-global');
  eq(npm && npm.confidence, 'high', 'npm path must be high confidence');
  eq(upd.detectNpmInstall(globalPath, ''), null, 'missing npm prefix must not detect');
  eq(upd.detectNpmInstall('C:/proj/node_modules/@rocaccel/agent-task-board/server.js', 'C:/npm/bin'),
    null, 'local install must not detect');
  eq(upd.detectNpmInstall('C:/work/agent-task-board/server.js', 'C:/work'), null, 'repo path must not detect');

  const plan = upd.resolvePlan({
    channel: 'npm-global',
    toVersion: '9.9.9',
    defaultPlan: { type: 'manual-install' },
  });
  eq(plan.type, 'delegate-command', 'npm channel must delegate');
  eq(plan.command.join(' '), 'npm install -g github:Rocaccel/agent-task-board#v9.9.9', 'github tag command');
  eq(plan.mode, 'execute', 'delegate must execute');

  const blocked = upd.resolvePlan({
    channel: 'unmanaged',
    toVersion: '9.9.9',
    defaultPlan: { type: 'native-in-place' },
  });
  eq(blocked.type, 'manual-install', 'native-in-place must be blocked');

  eq(upd.resolvePlan({
    channel: 'unmanaged',
    toVersion: '9.9.9',
    defaultPlan: { type: 'manual-install' },
  }), null, 'other plans must keep the default');
});

check('update success restarts the server and the page waits for it', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8').replaceAll('\r\n', '\n');
  const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const branch = "if (result.status === 'updated') {\n        const child = await spawnRestart();";
  eq(server.includes(branch), true, 'update must spawn a restart on success');
  eq(app.includes('waitForRestart(settingsBootId, currentPort())'), true,
    'update button must wait for the restart');
});

Promise.all(pending).then(() => {
  console.log('\n%d/%d passed', passed, passed + failed);
  process.exit(failed ? 1 : 0);
});
