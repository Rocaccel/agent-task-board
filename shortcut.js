'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SHORTCUT_NAME = 'Task Board';

const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$progId = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice' -Name ProgId).ProgId",
  "$cmd = (Get-Item -Path ('Registry::HKEY_CLASSES_ROOT\\' + $progId + '\\shell\\open\\command')).GetValue('')",
  "if ($cmd.StartsWith('\"')) { $exe = $cmd.Substring(1, $cmd.IndexOf('\"', 1) - 1) } else { $exe = ($cmd -split ' ')[0] }",
  "$desktop = [Environment]::GetFolderPath('Desktop')",
  "$lnk = Join-Path $desktop 'Task Board.lnk'",
  "$s = (New-Object -COM WScript.Shell).CreateShortcut($lnk)",
  "$s.TargetPath = $exe",
  "$s.Arguments = '--app=' + $env:TB_URL",
  "$s.WorkingDirectory = Split-Path -Parent $exe",
  "$s.IconLocation = $exe + ',0'",
  "$s.Description = 'Task Board'",
  "$s.Save()",
  "Write-Output $lnk",
].join('; ');

function run(file, args, env) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 60000, env },
      (error, stdout, stderr) => {
        if (error) {
          const text = String(stderr || '').split('\n')[0].trim() || error.message;
          reject(new Error(text));
          return;
        }
        resolve(String(stdout || '').trim());
      });
  });
}

function desktopDir() {
  const dir = path.join(os.homedir(), 'Desktop');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function createWindows(url) {
  const out = await run('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT],
    { ...process.env, TB_URL: url });
  if (!out || !fs.existsSync(out)) throw new Error('cannot create desktop shortcut');
  return out;
}

function parseExecCommand(content) {
  for (const raw of String(content).split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('Exec=')) continue;
    const value = line.slice(5).trim();
    if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      if (end > 0) return value.slice(1, end);
    }
    const fields = value.split(/\s+/);
    return fields.length ? fields[0] : '';
  }
  return '';
}

function browserCandidates() {
  const dirs = [];
  if (process.env.XDG_DATA_HOME) {
    dirs.push(path.join(process.env.XDG_DATA_HOME, 'applications'));
  } else {
    dirs.push(path.join(os.homedir(), '.local', 'share', 'applications'));
  }
  for (const dir of (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')) {
    if (dir) dirs.push(path.join(dir, 'applications'));
  }
  return dirs;
}

async function linuxBrowser() {
  let id = '';
  try {
    id = String(await run('xdg-settings', ['get', 'default-web-browser'])).trim();
  } catch {
  }
  if (!id) {
    try {
      id = String(await run('xdg-mime', ['query', 'default', 'x-scheme-handler/http'])).trim();
    } catch {
    }
  }
  if (!id) throw new Error('cannot find default browser');
  for (const dir of browserCandidates()) {
    const file = path.join(dir, id);
    let content;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const exe = parseExecCommand(content);
    if (!exe) continue;
    if (!exe.includes('/')) {
      const resolved = await run('sh', ['-c', 'command -v -- ' + exe]).catch(() => '');
      if (resolved) return resolved;
      continue;
    }
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error('cannot find default browser');
}

async function createLinux(url) {
  const desktop = desktopDir();
  const browser = await linuxBrowser();
  const file = path.join(desktop, SHORTCUT_NAME + '.desktop');
  const content = '[Desktop Entry]\n' +
    'Type=Application\n' +
    'Name=' + SHORTCUT_NAME + '\n' +
    'Exec=' + shellQuote(browser) + ' --app=' + url + '\n' +
    'Terminal=false\n' +
    'Categories=Utility;\n';
  fs.writeFileSync(file, content, { encoding: 'utf8', mode: 0o755 });
  return file;
}

function shellQuote(value) {
  return '"' + value.replace(/"/g, '\\"') + '"';
}

async function createDesktopShortcut(url) {
  if (process.platform === 'win32') return createWindows(url);
  if (process.platform === 'linux') return createLinux(url);
  throw new Error('desktop shortcut is not supported on ' + process.platform);
}

module.exports = { createDesktopShortcut, SHORTCUT_NAME };
