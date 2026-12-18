#!/usr/bin/env node
'use strict';
// Thin entry point for `npm install -g github:...`.
// Launches server.js and opens the board in the default browser.
// Paths resolve relative to this file (__dirname), not process.cwd(),
// so a global install from GitHub keeps working.
const path = require('path');
const { spawn } = require('child_process');

const serverPath = path.join(__dirname, '..', 'server.js');
const args = process.argv.slice(2);

// Extract port if provided
let port = 3000;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--port') { port = Number(args[++i]) || 3000; }
  else if (a.startsWith('--port=')) { port = Number(a.slice(7)) || 3000; }
}
const url = `http://localhost:${port}/`;

// Spawn server process, forwarding arguments
const child = spawn(process.execPath, [serverPath, ...args], { stdio: 'inherit' });

child.on('error', (err) => {
  console.error('task-board: cannot start server:', err.message);
  process.exit(1);
});

let opened = false;
child.on('exit', (code) => {
  if (!opened) process.exit(code || 0);
});

setTimeout(() => {
  opened = true;
  let cmd, shellArgs;
  if (process.platform === 'win32') {
    cmd = 'cmd.exe';
    shellArgs = ['/c', 'start', '""', url];
  } else if (process.platform === 'darwin') {
    cmd = 'open';
    shellArgs = [url];
  } else {
    cmd = 'xdg-open';
    shellArgs = [url];
  }
  const opener = spawn(cmd, shellArgs, { stdio: 'ignore', detached: true });
  opener.unref();
}, 1500);
