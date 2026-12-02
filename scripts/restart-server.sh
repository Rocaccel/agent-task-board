#!/usr/bin/env bash
# Restart Task Board server (Go): kill existing task-board, then start it.
# Uses release/latest/task-board built by build-release.ps1 (or equivalent)
# Usage: ./scripts/restart-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -f /tmp/task-board.pid ]]; then
  kill "$(cat /tmp/task-board.pid)" 2>/dev/null || true
  sleep 1
fi
pkill -f "task-board serve" 2>/dev/null || true
sleep 1
nohup ./release/latest/task-board serve > /tmp/task-board.log 2>&1 &
echo $! > /tmp/task-board.pid
echo "Task Board restarted (pid $!)"