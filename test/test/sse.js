// SSE test: initial state on connect + push on external file change.
// Run against a running server: node test/sse.js <project-name>
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const project = process.argv[2];
if (!project) {
  console.log('usage: node test/sse.js <project-name>');
  process.exit(1);
}
// same rule as the server: projects live under ~/agent-task-board/<name>
const folder = path.join(os.homedir(), 'agent-task-board', project);
const file = path.join(folder, 'TODO.md');
const original = fs.readFileSync(file, 'utf8');
let gotInitial = false;
let gotUpdate = false;
let burst = null;

// Every exit path must leave the project file as it was: the external write
// below would otherwise survive a failed run.
function restore() {
  if (burst) clearInterval(burst);
  try { fs.writeFileSync(file, original, 'utf8'); } catch {}
}

const req = http.get(
  { host: 'localhost', port: Number(process.env.PORT) || 3000,
    path: '/events?project=' + encodeURIComponent(project) },
  (res) => {
    if (res.statusCode !== 200) {
      console.log('FAIL connect | status ' + res.statusCode);
      process.exit(1);
    }
    res.on('data', (d) => {
      const s = d.toString();
      if (s.includes('"type":"board"') && !gotInitial) {
        gotInitial = true;
        console.log('PASS initial board event');
        setTimeout(() => {
          let writes = 0;
          burst = setInterval(() => {
            fs.writeFileSync(file, original + '\n- Added externally @high\n');
            if (++writes >= 8) clearInterval(burst);
          }, 50);
        }, 200);
      }
      if (s.includes('Added externally')) {
        gotUpdate = true;
        console.log('PASS update event on external file change');
        restore();
        console.log('\n2/2 passed');
        process.exit(0);
      }
    });
  }
);
req.on('error', (e) => {
  restore();
  console.log('FAIL connect | ' + e.message);
  process.exit(1);
});
setTimeout(() => {
  restore();
  const step = gotInitial ? 'update event on external file change'
    : 'initial board event';
  console.log('FAIL ' + step + ' | timeout ' + JSON.stringify({ gotInitial, gotUpdate }));
  process.exit(1);
}, 5000);
