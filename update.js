'use strict';

const { execSync } = require('child_process');
const fs = require('fs');

const APP_NAME = 'agent-task-board';
const PKG_NAME = '@rocaccel/agent-task-board';
const GITHUB_OWNER = 'Rocaccel';
const GITHUB_REPO = 'agent-task-board';

let kit = null;

function npmGlobalPrefix() {
  try {
    const out = execSync('npm prefix -g', {
      shell: true,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
    });
    return fs.realpathSync(String(out).trim()).replaceAll('\\', '/');
  } catch {
    return '';
  }
}

function detectNpmInstall(execPath, prefix = npmGlobalPrefix()) {
  if (!prefix) return null;
  const p = String(execPath).replaceAll('\\', '/');
  if (!p.startsWith(prefix + '/')) return null;
  if (!p.includes(`node_modules/${PKG_NAME}/`)) return null;
  return {
    channel: 'npm-global',
    confidence: 'high',
    evidence: [{ source: 'path_pattern', detail: 'app runs from the npm global prefix' }],
  };
}

function resolvePlan({ channel, toVersion, defaultPlan }) {
  if (channel === 'npm-global') {
    return {
      type: 'delegate-command',
      channel: 'npm-global',
      command: ['npm', 'install', '-g', `github:${GITHUB_OWNER}/${GITHUB_REPO}#v${toVersion}`],
      mode: 'execute',
    };
  }
  if (defaultPlan.type === 'native-in-place') {
    return {
      type: 'manual-install',
      reason: 'release archive is not a runnable binary',
      instructions: 'Please reinstall using your preferred installation method.',
    };
  }
  return null;
}

function getKit() {
  if (kit) return kit;
  try {
    const { UpdateKit } = require('update-kit');
    kit = new UpdateKit({
      appName: APP_NAME,
      currentVersion: require('./package.json').version,
      executablePath: __filename,
      delegateMode: 'execute',
      sources: [
        { type: 'github', owner: GITHUB_OWNER, repo: GITHUB_REPO },
      ],
      customDetectors: [{ detect: detectNpmInstall }],
      customPlanResolver: resolvePlan,
    });
    return kit;
  } catch (err) {
    return null;
  }
}

async function checkForUpdate() {
  const updater = getKit();
  if (!updater) {
    return {
      status: 'error',
      message: 'Update module not available. Install with: npm install',
    };
  }

  try {
    const result = await updater.checkUpdate('blocking');
    switch (result.kind) {
      case 'available':
        return {
          status: 'update-available',
          latest: result.latest,
          url: result.releaseUrl,
        };
      case 'up-to-date':
        return { status: 'up-to-date', message: 'You have the latest version.' };
      default:
        return {
          status: 'error',
          message: result.reason || 'Update check failed',
        };
    }
  } catch (err) {
    return {
      status: 'error',
      message: err.message || String(err),
    };
  }
}

async function checkAndApplyUpdate() {
  const updater = getKit();
  if (!updater) {
    return {
      status: 'error',
      message: 'Update module not available. Install with: npm install',
    };
  }

  try {
    const result = await updater.autoUpdate();
    switch (result.kind) {
      case 'success':
        return {
          status: 'updated',
          fromVersion: result.fromVersion,
          toVersion: result.toVersion,
          message: `Updated to version ${result.toVersion}`,
        };
      case 'needs-restart':
        return { status: 'error', message: result.message };
      case 'up-to-date':
        return { status: 'up-to-date', message: 'Already up to date' };
      case 'failed':
        return {
          status: 'error',
          message: (result.error && result.error.message) || 'Update failed',
        };
      default:
        return { status: 'error', message: 'Unexpected update result: ' + result.kind };
    }
  } catch (err) {
    return {
      status: 'error',
      message: err.message || String(err),
    };
  }
}

module.exports = { checkForUpdate, checkAndApplyUpdate, getKit, detectNpmInstall, resolvePlan };
