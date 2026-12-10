#!/usr/bin/env bash
# Start Task Board server (Go) in the background.
# Uses release/latest/task-board-cli.exe built by build-release.ps1 (or equivalent).
# Usage: ./scripts/start-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(go env GOOS)" == "windows" ]]; then
    nohup ./release/latest/task-board-cli.exe --consoleless > /tmp/task-board.log 2>&1 &
else
    nohup ./release/latest/task-board --consoleless > /tmp/task-board.log 2>&1 &
fi
echo $! > /tmp/task-board.pid
echo "Task Board started (pid $!)"