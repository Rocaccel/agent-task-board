#!/usr/bin/env bash
# Start Task Board server (Go) in the background.
# Usage: ./scripts/start-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."
nohup ./task-board serve > /tmp/task-board.log 2>&1 &
echo $! > /tmp/task-board.pid
echo "Task Board started (pid $!)"