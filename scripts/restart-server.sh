#!/usr/bin/env bash
# Restart Task Board server (Go): kill existing, then start it.
# Uses the release/latest binary built by the build script (or equivalent).
# Usage: ./scripts/restart-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(go env GOOS)" == "windows" ]]; then
    binary="release/latest/task-board-cli.exe"
else
    binary="release/latest/task-board"
fi

if [[ -f /tmp/task-board.pid ]]; then
    kill "$(cat /tmp/task-board.pid)" 2>/dev/null || true
    sleep 1
fi
pkill -f "$binary" 2>/dev/null || true
sleep 1
nohup "$binary" --consoleless > /tmp/task-board.log 2>&1 &
echo $! > /tmp/task-board.pid
echo "Task Board restarted (pid $!)"