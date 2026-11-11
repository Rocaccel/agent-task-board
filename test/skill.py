# Tests for the task-board skill script (Phase 3, OpenCode integration).
# The script lives outside the repo: ~/.config/opencode/skills/task-board/scripts/board.py
# (override with env SKILL_BOARD_PY). Self-contained, no server needed.
# Run: python test/skill.py
import json
import os
import pathlib
import subprocess
import sys
import tempfile

BOARD_PY = os.environ.get("SKILL_BOARD_PY") or os.path.join(
    os.path.expanduser("~"), ".config", "opencode", "skills",
    "task-board", "scripts", "board.py")

CANON = """# Tasks

## Backlog
- setup lint @medium
- write README

## In Progress
- build kanban server

## Done
- init repo

## Blocked
- waiting for API keys @high

## Review
- check screenshots
"""

passed = failed = 0


def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS", name)
    else:
        failed += 1
        print("FAIL", name, extra)


def run(*args, folder=None):
    cmd = [sys.executable, BOARD_PY, *args]
    if folder:
        cmd += ["--folder", str(folder)]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout + r.stderr


def main():
    if not os.path.isfile(BOARD_PY):
        print("FAIL skill script not found:", BOARD_PY)
        return 1

    tmp = pathlib.Path(tempfile.mkdtemp(prefix="tb-skill-"))
    todo = tmp / "todo.md"
    todo.write_text(CANON, encoding="utf-8", newline="\n")

    # ---- stats ----
    code, out = run("stats", folder=tmp)
    check("stats exit 0", code == 0, code)
    check("stats shows project name", "Project: " + tmp.name in out, out)
    check("stats total excludes Blocked",
          "Tasks: 5 total" in out, out)  # 6 tasks - 1 blocked
    check("stats done count", "Done: 1" in out, out)
    check("stats in-progress count", "In Progress: 1" in out, out)
    check("stats backlog count", "Backlog: 2" in out, out)
    check("stats extra section listed", "Review: 1" in out, out)
    check("stats blocked shown separately and skipped",
          "Blocked: 1" in out and "not processed" in out, out)

    # ---- done: fuzzy match, move into the Done section ----
    code, out = run("done", "lint", folder=tmp)
    check("done matches substring", code == 0 and "setup lint" in out, out)
    text = todo.read_text(encoding="utf-8")
    check("done moves task into Done section",
          "- setup lint @medium" in text.split("## Done")[1]
          and "- setup lint @medium" not in text.split("## Done")[0],
          text)
    check("done writes a plain line, no checkbox",
          "[x]" not in text and "[ ]" not in text, text)
    check("done leaves other lines alone",
          "- write README" in text and "- init repo" in text)
    check("done leaves Blocked untouched",
          "- waiting for API keys @high" in text, text)

    code, out = run("done", "setup lint", folder=tmp)
    check("done on already-done is a no-op", code == 0 and "already" in out, out)

    # ---- undone: move back from Done to Backlog ----
    code, out = run("undone", "write README", folder=tmp)
    # README sits in Backlog, not Done -> already not done
    check("undone no-op outside Done", code == 0 and "already" in out, out)
    run("done", "write README", folder=tmp)
    code, out = run("undone", "write README", folder=tmp)
    text = todo.read_text(encoding="utf-8")
    back = text.split("## Backlog")[1].split("##")[0]
    check("undone moves task back to Backlog",
          code == 0 and "- write README" in back, out)

    # ---- no match -> exit 2, file untouched ----
    before = todo.read_bytes()
    code, out = run("done", "totally unrelated thing", folder=tmp)
    check("no match exits 2", code == 2, code)
    check("no match prints candidates", "0." in out, out)
    check("no match does not modify file", todo.read_bytes() == before)

    # ---- Blocked refusal: query matches a blocked task only ----
    code, out = run("done", "waiting for API keys", folder=tmp)
    check("blocked task refused (exit 2)", code == 2, code)
    check("blocked refusal explains the rule",
          "Blocked task" in out and "2026-11-09" in out, out)
    check("blocked refusal leaves file intact", todo.read_bytes() == before)

    # ---- start: move a task to In Progress ----
    code, out = run("start", "write README", folder=tmp)
    text = todo.read_text(encoding="utf-8")
    check("start moves task out of Backlog", code == 0
          and "- write README" not in text.split("## In Progress")[0], out)
    check("start appends to In Progress",
          "- build kanban server\n- write README" in text.replace("\r\n", "\n"),
          text)
    check("start keeps other sections intact",
          "- waiting for API keys @high" in text and "- check screenshots" in text)
    code, out = run("start", "write README", folder=tmp)
    check("start on already in-progress is a no-op",
          code == 0 and "already" in out, out)
    code, out = run("start", "waiting for API keys", folder=tmp)
    check("start refuses blocked task", code == 2 and "Blocked task" in out, out)
    code, out = run("start", "check screenshots", folder=tmp)
    text = todo.read_text(encoding="utf-8")
    ip_body = text.split("## In Progress")[1].split("## Done")[0]
    check("start moves task from a custom section",
          code == 0
          and sum(1 for l in ip_body.splitlines() if l.startswith("- ")) == 3
          and "- check screenshots" in ip_body, out)

    # ---- start into a file with no In Progress section ----
    ip = tmp / "ip"
    ip.mkdir()
    ip_todo = ip / "TODO.md"
    ip_todo.write_text(
        "# Tasks\n\n## Backlog\n- first task\n\n## Done\n- old task\n",
        encoding="utf-8", newline="\n")
    code, out = run("start", "first task", folder=ip)
    text = ip_todo.read_text(encoding="utf-8")
    check("start creates In Progress section",
          code == 0 and "## In Progress\n\n- first task\n" in text, out)
    check("start places section before Done",
          text.index("## In Progress") < text.index("## Done"), text)
    check("start keeps a single blank line between sections",
          "\n\n\n" not in text, repr(text))

    # ---- missing file ----
    empty = tmp / "empty"
    empty.mkdir()
    code, out = run("done", "x", folder=empty)
    check("missing todo.md exits 1", code == 1, out)
    code, out = run("stats", folder=empty)
    check("stats on missing file stays friendly",
          code == 0 and "not found" in out, out)

    # ---- CRLF preservation ----
    crlf = tmp / "crlf"
    crlf.mkdir()
    crlf_todo = crlf / "todo.md"
    crlf_todo.write_bytes(b"# Tasks\r\n\r\n## Backlog\r\n- crlf task\r\n")
    code, out = run("done", "crlf task", folder=crlf)
    raw = crlf_todo.read_bytes()
    check("CRLF preserved after edit", code == 0 and b"\r\n" in raw, out)
    check("no mixed line endings",
          raw.replace(b"\r\n", b"").find(b"\n") == -1, raw)
    check("CRLF task moved to Done as a plain line",
          b"## Done" in raw and b"- crlf task" in raw
          and b"[ ]" not in raw and b"[x]" not in raw, raw)

    # ---- Cyrillic matching (regression: normalize used to strip non-ASCII) ----
    # Also uses the canonical TODO.md name (other fixtures cover todo.md fallback).
    ru = tmp / "ru"
    ru.mkdir()
    ru_todo = ru / "TODO.md"
    ru_todo.write_text(
        "# Задачи\n\n## Backlog\n- переименовать файл проекта\n"
        "- добавить кнопку удаления\n\n## Blocked\n- ждать ответа API\n",
        encoding="utf-8", newline="\n")
    code, out = run("done", "переименовать файл", folder=ru)
    check("russian task matched", code == 0 and "переименовать файл проекта" in out, out)
    check("russian task moved to Done",
          "- переименовать файл проекта"
          in ru_todo.read_text(encoding="utf-8").split("## Done")[1])
    code, out = run("done", "ждать ответа", folder=ru)
    check("russian blocked task refused",
          code == 2 and "Blocked task" in out, out)
    code, out = run("stats", folder=ru)
    check("russian stats with canonical TODO.md",
          code == 0 and "Tasks: 2 total" in out and "Done: 1" in out, out)

    # ---- legacy checkbox lines: still parse, normalized on move ----
    leg = tmp / "legacy"
    leg.mkdir()
    leg_todo = leg / "TODO.md"
    leg_todo.write_text(
        "# Tasks\n\n## Backlog\n- [ ] old style task\n\n"
        "## Done\n- [x] old done task\n",
        encoding="utf-8", newline="\n")
    code, out = run("stats", folder=leg)
    check("legacy checkboxes counted by section",
          code == 0 and "Done: 1" in out and "Backlog: 1" in out, out)
    code, out = run("done", "old style task", folder=leg)
    text = leg_todo.read_text(encoding="utf-8")
    check("legacy line rewritten plain when moved",
          code == 0 and "- old style task" in text.split("## Done")[1]
          and "- [ ]" not in text, text)

    # ---- golden grammar fixtures: the same manifest unit.js asserts ----
    grammar = json.loads(
        (pathlib.Path(__file__).resolve().parent / "fixtures" / "grammar.json")
        .read_text(encoding="utf-8"))
    for case in grammar["cases"]:
        gdir = tmp / ("gold-" + case["name"])
        gdir.mkdir()
        (gdir / "TODO.md").write_text(case["md"], encoding="utf-8", newline="")
        code, out = run("stats", folder=gdir)
        secs = case["sections"]

        def count(name):
            return sum(len(s["tasks"]) for s in secs
                       if s["name"].lower() == name)

        total = sum(len(s["tasks"]) for s in secs
                    if s["name"].lower() != "blocked")
        want = ["Tasks: %d total" % total,
                "Done: %d" % count("done"),
                "In Progress: %d" % count("in progress"),
                "Backlog: %d" % count("backlog")]
        if count("blocked"):
            want.append("Blocked: %d" % count("blocked"))
        for s in secs:
            n = s["name"].lower()
            if n not in ("done", "in progress", "backlog", "blocked"):
                want.append("%s: %d" % (s["name"], len(s["tasks"])))
        check("grammar stats: " + case["name"],
              code == 0 and all(w in out for w in want),
              out)

    print("\n%d/%d passed" % (passed, passed + failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
