'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

let handle = null;
let openPath = null;

function dir() {
  const base = (process.env.TASK_BOARD_CONFIG_DIR || '').trim() ||
    path.join(os.homedir(), '.task-board');
  return path.join(base, 'log');
}

function stamp() {
  const d = new Date();
  const p = (n, w) => String(n).padStart(w, '0');
  return p(d.getFullYear(), 4) + '-' + p(d.getMonth() + 1, 2) + '-' +
    p(d.getDate(), 2) + '_' + p(d.getHours(), 2) + '-' + p(d.getMinutes(), 2) +
    '-' + p(d.getSeconds(), 2) + '.' + p(d.getMilliseconds(), 3);
}

function open() {
  if (handle !== null) return;
  const logDir = dir();
  fs.mkdirSync(logDir, { recursive: true });
  openPath = path.join(logDir, stamp() + '.log');
  handle = fs.openSync(openPath, 'a');
}

function write(line) {
  if (handle === null) return;
  try {
    fs.writeSync(handle, line + '\n');
  } catch {
  }
}

function clear() {
  const logDir = dir();
  let names;
  try {
    names = fs.readdirSync(logDir);
  } catch (err) {
    if (err.code === 'ENOENT') return { deleted: 0, error: null };
    return { deleted: 0, error: err };
  }
  let deleted = 0;
  let firstError = null;
  for (const name of names) {
    if (!name.endsWith('.log')) continue;
    const target = path.join(logDir, name);
    if (target === openPath) continue;
    try {
      if (fs.statSync(target).isDirectory()) continue;
      fs.unlinkSync(target);
      deleted++;
    } catch (err) {
      if (!firstError) firstError = err;
    }
  }
  if (firstError) {
    return {
      deleted,
      error: new Error(`deleted ${deleted} log files, then failed: ${firstError.code || firstError.message}`),
    };
  }
  return { deleted, error: null };
}

module.exports = { dir, open, write, clear };
