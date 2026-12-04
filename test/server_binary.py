"""Fresh server binary for a test run.

Tests must never run a stale build: the binary is compiled into a temp folder
and rebuilt whenever the source is newer than it. Nothing is written to the
repository root.
"""

import os
import pathlib
import subprocess
import sys
import tempfile

PROJECT = pathlib.Path(__file__).resolve().parents[1]
BINARY_NAME = "task-board-cli.exe" if os.name == "nt" else "task-board"

# Everything that ends up in the embedded frontend, plus all Go sources.
EMBEDDED = PROJECT / "internal" / "server"
SOURCE_SUFFIXES = {".go"}


def binary_path():
    """Where a test run keeps the binary it builds."""
    return pathlib.Path(tempfile.gettempdir()) / "task-board-test" / BINARY_NAME


def _newest_source_mtime():
    """Newest change among the files the binary is built from."""
    newest = 0.0
    for path in PROJECT.rglob("*"):
        if "release" in path.parts or ".git" in path.parts:
            continue
        if path.suffix in SOURCE_SUFFIXES:
            candidate = path
        elif path.parent == EMBEDDED and path.suffix in (".html", ".js", ".css", ".svg"):
            candidate = path
        else:
            continue
        try:
            newest = max(newest, candidate.stat().st_mtime)
        except OSError:
            pass
    return newest


def build_binary():
    """Return a binary built from the current source, compiling if needed."""
    out = binary_path()
    if out.exists() and out.stat().st_mtime >= _newest_source_mtime():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        ["go", "build", "-o", str(out), "."],
        cwd=str(PROJECT), capture_output=True, text=True)
    if result.returncode != 0 or not out.exists():
        sys.stderr.write(result.stdout or "")
        sys.stderr.write(result.stderr or "")
        raise SystemExit("go build failed")
    return out
