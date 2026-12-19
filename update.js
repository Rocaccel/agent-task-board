'use strict';

const { UpdateKit } = require('update-kit');

const APP_NAME = 'agent-task-board';
const GITHUB_OWNER = 'Rocaccel';
const GITHUB_REPO = 'agent-task-board';

let kit = null;

function getKit() {
  if (kit) return kit;
  try {
    kit = new UpdateKit({
      appName: APP_NAME,
      currentVersion: require('./package.json').version,
      source: {
        type: 'github',
        owner: GITHUB_OWNER,
        repo: GITHUB_REPO,
      },
    });
    return kit;
  } catch (err) {
    return null;
  }
}

async function checkAndApplyUpdate() {
  const kit = getKit();
  if (!kit) {
    return {
      status: 'error',
      message: 'Update module not available. Install with: npm install',
    };
  }

  try {
    const result = await kit.autoUpdate();
    
    if (result.updated) {
      return {
        status: 'updated',
        fromVersion: result.fromVersion,
        toVersion: result.toVersion,
        message: `Updated to version ${result.toVersion}`,
      };
    }
    
    return {
      status: 'up-to-date',
      fromVersion: result.currentVersion,
      toVersion: result.currentVersion,
      message: 'Already up to date',
    };
  } catch (err) {
    return {
      status: 'error',
      message: err.message || String(err),
    };
  }
}

module.exports = { checkAndApplyUpdate, getKit };
