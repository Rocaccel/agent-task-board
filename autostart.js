'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP_NAME = 'TaskBoard';
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

function winCommand() {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  return '"' + path.join(systemRoot, 'System32', 'wscript.exe') + '" "' +
    path.join(__dirname, 'start-server.vbs') + '"';
}

function unixArgv() {
  return [process.execPath, path.join(__dirname, 'server.js')];
}

function entryFile() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.taskboard.plist');
  }
  return path.join(os.homedir(), '.config', 'autostart', 'taskboard.desktop');
}

function plistFile(command) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' +
    '  <key>Label</key>\n  <string>com.taskboard</string>\n' +
    '  <key>ProgramArguments</key>\n  <array>\n' +
    command.map((arg) => '    <string>' + escapeXml(arg) + '</string>\n').join('') +
    '  </array>\n' +
    '  <key>RunAtLoad</key>\n  <true/>\n' +
    '</dict>\n</plist>\n';
}

function desktopFile(command) {
  return '[Desktop Entry]\n' +
    'Type=Application\n' +
    'Name=Task Board\n' +
    'Exec=' + command.map(shellQuote).join(' ') + '\n' +
    'X-GNOME-Autostart-enabled=true\n';
}

function escapeXml(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shellQuote(value) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function windowsStatus() {
  try {
    const out = execFileSync('reg', ['QUERY', RUN_KEY, '/v', APP_NAME], { encoding: 'utf8' });
    const match = out.match(/REG_SZ\s+([^\r\n]+)/);
    return { active: true, detail: match ? match[1].trim() : '' };
  } catch {
    return { active: false, detail: '' };
  }
}

function windowsEnable() {
  execFileSync('reg',
    ['ADD', RUN_KEY, '/v', APP_NAME, '/t', 'REG_SZ', '/d', winCommand(), '/f'],
    { stdio: 'ignore' });
}

function windowsDisable() {
  if (!windowsStatus().active) return;
  execFileSync('reg', ['DELETE', RUN_KEY, '/v', APP_NAME, '/f'], { stdio: 'ignore' });
}

function unixStatus() {
  const file = entryFile();
  try {
    return { active: fs.statSync(file).isFile(), detail: file };
  } catch {
    return { active: false, detail: '' };
  }
}

function unixEnable() {
  const file = entryFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const command = unixArgv();
  const body = process.platform === 'darwin' ? plistFile(command) : desktopFile(command);
  fs.writeFileSync(file, body, 'utf8');
}

function unixDisable() {
  try {
    fs.unlinkSync(entryFile());
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

function status() {
  return process.platform === 'win32' ? windowsStatus() : unixStatus();
}

function enable() {
  if (process.platform === 'win32') windowsEnable();
  else unixEnable();
}

function disable() {
  if (process.platform === 'win32') windowsDisable();
  else unixDisable();
}

module.exports = { APP_NAME, RUN_KEY, status, enable, disable };
