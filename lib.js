'use strict';

// Task Board domain library: TODO.md parsing, task actions, board building.
// Domain logic plus the file reads it needs; no HTTP and no listening
// socket - server.js wires this to the network. Node 18+.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const FILE_NAMES = ['TODO.md']; // the only board file name
const CANONICAL_SECTIONS = ['Backlog', 'In Progress', 'Done', 'Stash'];
// Task line: "- text". Legacy checkbox ("- [ ] text" / "- [x] text") still
// parses, but state comes from the section alone and any rewrite drops it.
const TASK_RE = /^(\s*-\s+)(?:\[([ xX])\]\s+)?(.*)$/;

// The board file of a project: one fixed name, no legacy fallback.
function todoPath(folder) {
  return path.join(folder, FILE_NAMES[0]);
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
    // Heading: "##" + whitespace + a non-blank name. A bare "## " line is
    // inert content — the same rule as the skill script (board.py), so both
    // parsers always see the same tasks.
    const m = /^##\s+(\S.*?)\s*$/.exec(line);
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

// Priority cycling on click: none -> @low -> @mid -> @high -> none.
// @medium (legacy) counts as @mid.
const PRIO_RE = /(^|\s)@(high|mid|medium|low)(?=\s|$)/i;
// Служебные теги со временем создания/редактирования. Не приоритет,
// не отображаются как обычные теги, хранятся в конце строки задачи.
const SYS_TAG_RE = /@(?:created|edited):\S*/gi;
const CREATED_TAG = /@created:\S*/i;

function stripSysTags(text) {
  return text.replace(SYS_TAG_RE, '').replace(/\s+/g, ' ').trim();
}
function sysCreatedTag(text) {
  const m = text.match(CREATED_TAG);
  return m ? m[0] : '@created:' + new Date().toISOString();
}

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
  let base = text;
  if (m) {
    // Drop the tag and normalize only the whitespace at the cut: the rest of
    // the text keeps its exact spacing (no global collapse).
    const tagStart = m.index + m[1].length;
    const tagEnd = m.index + m[0].length;
    const before = text.slice(0, tagStart).replace(/\s+$/, '');
    const after = text.slice(tagEnd).replace(/^\s+/, '');
    base = before && after ? before + ' ' + after : before + after;
  }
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

// Create a missing section, keeping markdown separation tidy. Placement
// matches the skill script: a canonical section goes before the first
// section ordered after it (Done lands before Stash), anything custom
// goes at the end.
function addSection(doc, name) {
  const canon = CANONICAL_SECTIONS.map((s) => s.toLowerCase());
  const rank = canon.indexOf(name.trim().toLowerCase());
  let at = doc.sections.length;
  if (rank >= 0) {
    const next = doc.sections.findIndex(
      (s) => canon.indexOf(s.name.trim().toLowerCase()) > rank);
    if (next >= 0) at = next;
  }
  const prev = doc.sections[at - 1];
  if (prev && prev.lines.length && prev.lines[prev.lines.length - 1].trim() !== '') {
    prev.lines.push('');
  }
  const sec = { name, lines: [''] };
  doc.sections.splice(at, 0, sec);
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
    return fs.readFileSync(todoPath(folder), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function readBoard(folder) {
  return buildBoard(folder, readTodo(folder));
}

// ---------- mutations ----------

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
// silently overwritten. Returns the written text and the new board; the
// caller broadcasts when it holds live state.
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
  return { text, board: buildBoard(folder, text) };
}

function requireInt(value, field) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, field + ' must be a non-negative integer');
  return n;
}

// Task at `index` of `tasks`, or 400: every mutation case looks one up the
// same way and reports a missing task identically.
function requireTask(tasks, index, field) {
  const t = tasks[requireInt(index, field || 'index')];
  if (!t) throw new HttpError(400, 'task not found');
  return t;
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
      const t = requireTask(tasksOf(sec), body.index);
      sec.lines.splice(t.line, 1);
      break;
    }
    case 'edit': {
      const sec = requireSection(doc, body.section);
      const t = requireTask(tasksOf(sec), body.index);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) throw new HttpError(400, 'text required');
      if (/[\r\n]/.test(text)) throw new HttpError(400, 'text must be a single line');
      // the line came from tasksOf: TASK_RE always matches here
      const m = TASK_RE.exec(sec.lines[t.line]);
      const now = new Date().toISOString();
      const createdMatch = m[3].match(CREATED_TAG);
      const created = createdMatch ? createdMatch[0].slice('@created:'.length) : now;
      sec.lines[t.line] =
        m[1] + stripSysTags(text) + ' @created:' + created + ' @edited:' + now;
      break;
    }
    case 'move': {
      const fromName = body.from && body.from.section;
      const src = requireSection(doc, fromName);
      const srcTask = requireTask(tasksOf(src), body.from && body.from.index, 'from.index');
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
      const t = requireTask(tasksOf(sec), body.index);
      // the line came from tasksOf: TASK_RE always matches here
      const m = TASK_RE.exec(sec.lines[t.line]);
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
      // and any card tagged @loop (the loop tag marks recurring tasks)
      const sec = requireSection(doc, body.section);
      const rest = [];
      for (const line of sec.lines) {
        if (TASK_RE.test(line) && !/@loop(?![\w-])/i.test(taskText(line))) continue;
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
      if (/[\r\n]/.test(text)) throw new HttpError(400, 'text must be a single line');
      const sec = findSection(doc, section) || addSection(doc, section);
      const tasks = tasksOf(sec);
      // New cards land at the top of their column; время создания хранится
      // в служебном теге, который UI не показывает как обычный тег.
      sec.lines.splice(
        insertLineFor(sec, 0, tasks),
        0,
        '- ' + text + ' @created:' + new Date().toISOString()
      );
      break;
    }
    default:
      throw new HttpError(400, 'unknown action: ' + String(body.action));
  }
}

module.exports = {
  HttpError, FILE_NAMES, CANONICAL_SECTIONS, TASK_RE,
  parseTodo, tasksOf, taskText, plainTask, extractTags,
  findSection, PRIO_RE, prioRank, cyclePrio, sortSectionByPriority,
  addSection, insertLineFor, serialize, revOf, buildBoard, readTodo, readBoard,
  todoPath, requireInt, requireSection, requireSectionName, requireTask,
  applyAction, writeAtomic, mutate,
};
