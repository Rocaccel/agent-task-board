'use strict';

const APP_NAME = 'agent-task-board';
const GITHUB_OWNER = 'Rocaccel';
const GITHUB_REPO = 'agent-task-board';

let kit = null;

function getKit() {
  if (kit) return kit;
  try {
    const { UpdateKit } = require('update-kit');
    kit = new UpdateKit({
      appName: APP_NAME,
      currentVersion: require('./package.json').version,
      sources: [
        { type: 'github', owner: GITHUB_OWNER, repo: GITHUB_REPO },
      ],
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
        return { status: 'updated', message: result.message };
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

module.exports = { checkForUpdate, checkAndApplyUpdate, getKit };
