#!/usr/bin/env bash
# Start Task Board server (Go) in the background.
# Uses release/latest/task-board built by build-release.ps1 (or equivalent)
# Usage: ./scripts/start-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."
nohup ./release/latest/task-board serve > /tmp/task-board.log 2>&1 &
echo $! > /tmp/task-board.pid
echo "Task Board started (pid $!)"