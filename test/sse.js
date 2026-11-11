// SSE test: initial state on connect + push on external file change.
// Run against a running server: node test/sse.js <path-to-project-folder>
const http = require('http');
const fs = require('fs');
const path = require('path');

const folder = process.argv[2];
// same rule as the server: TODO.md first, legacy todo.md as fallback
const file = ['TODO.md', 'todo.md']
  .map((n) => path.join(folder, n))
  .find((p) => fs.existsSync(p)) || path.join(folder, 'TODO.md');
const original = fs.readFileSync(file, 'utf8');
let gotInitial = false;
let gotUpdate = false;

// Every exit path must leave the project file as it was: the external write
// below would otherwise survive a failed run.
function restore() {
  try { fs.writeFileSync(file, original, 'utf8'); } catch {}
}

const req = http.get(
  { host: 'localhost', port: 3000, path: '/events?folder=' + encodeURIComponent(folder) },
  (res) => {
    if (res.statusCode !== 200) {
      console.log('FAIL: status', res.statusCode);
      process.exit(1);
    }
    res.on('data', (d) => {
      const s = d.toString();
      if (s.includes('"type":"board"') && !gotInitial) {
        gotInitial = true;
        console.log('OK: initial board event');
        setTimeout(() => {
          fs.writeFileSync(file, original + '\n- Added externally @high\n', 'utf8');
        }, 200);
      }
      if (s.includes('Added externally')) {
        gotUpdate = true;
        console.log('OK: update event on external file change');
        restore();
        process.exit(0);
      }
    });
  }
);
req.on('error', (e) => {
  restore();
  console.log('FAIL:', e.message);
  process.exit(1);
});
setTimeout(() => {
  restore();
  console.log('FAIL: timeout', { gotInitial, gotUpdate });
  process.exit(1);
}, 5000);
