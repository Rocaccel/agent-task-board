'use strict';

const { execFile } = require('child_process');
const path = require('path');

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 120000 },
      (error, stdout, stderr) => {
        resolve({
          out: String(stdout || '').trim(),
          err: String(stderr || '').trim(),
          code: error && typeof error.code === 'number' ? error.code : 0,
          failed: !!error,
        });
      });
  });
}

function firstLine(text) {
  const line = String(text || '').split('\n')[0].trim();
  return line;
}

async function pickWindows() {
  const script = "Add-Type -AssemblyName System.Windows.Forms; " +
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog; " +
    "$d.Description = 'Choose projects folder'; " +
    "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }";
  const r = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', script]);
  if (r.out) return r.out;
  if (r.failed) {
    throw new Error('folder picker failed: ' + (firstLine(r.err) || String(r.code)));
  }
  return '';
}

async function pickDarwin() {
  const r = await run('osascript', ['-e',
    'POSIX path of (choose folder with prompt "Choose projects folder")']);
  if (r.out) return r.out;
  const text = (r.err || '').toLowerCase();
  if (r.code === 1 && (text.includes('(-128)') || text.includes('user canceled') ||
    text.includes('user cancelled'))) return '';
  if (r.failed) throw new Error('folder picker failed: ' + firstLine(r.err));
  return '';
}

async function pickUnix() {
  const zenity = await run('zenity', ['--file-selection', '--directory',
    '--title=Choose projects folder']);
  if (zenity.out) return zenity.out;
  if (zenity.code === 1 && !zenity.err.trim()) return '';
  const zenityProblem = firstLine(zenity.err) || String(zenity.code);
  const kdialog = await run('kdialog', ['--getdirectory', '.']);
  if (kdialog.out) return kdialog.out;
  if (kdialog.code === 1 && !kdialog.err.trim()) return '';
  throw new Error('folder picker failed: zenity: ' + zenityProblem +
    '; kdialog: ' + (firstLine(kdialog.err) || String(kdialog.code)));
}

async function pickFolder() {
  if (process.platform === 'win32') return pickWindows();
  if (process.platform === 'darwin') return pickDarwin();
  return pickUnix();
}

function resolvePicked(value) {
  return value ? path.resolve(value) : '';
}

module.exports = { pickFolder, resolvePicked };
