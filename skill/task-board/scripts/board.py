#!/usr/bin/env python3
"""Task board CLI for the OpenCode integration skill.

Commands:
    stats            show task stats for a project (Stash excluded)
    add <text>       add a new task to a section (default: Backlog)
    start <text>     move the matching task to In Progress (before working on it)
    done <text>      move the matching task into the Done section
    undone <text>    move the matching task back from Done to Backlog

Task lines are plain "- text" (no [ ] / [x] checkboxes): the section a task
sits in is its state. Legacy checkbox lines still parse and are rewritten as
plain lines when moved.

All commands take an optional --project NAME (default: "global").
The file is at ~/agent-task-board/{project}/TODO.md.
The file is rewritten atomically (temp file + swap), preserving line
endings, and re-read right before the write — a browser save landing in
between is picked up instead of lost. The board server's fs.watch sees
the swap and pushes it to the browser over SSE.

Exit codes: 0 = ok, 1 = error (bad input / no match), 2 = ambiguous match
(candidates are printed to stdout).
"""
import argparse
import difflib
import os
import re
import sys
import time
from datetime import datetime, timezone

STASH = "Stash"  # section name (case-insensitive) the agent must never touch
DONE = "Done"
BACKLOG = "Backlog"
IN_PROGRESS = "In Progress"
# Plain "- text"; legacy "- [ ] text" / "- [x] text" still parses (groups:
# indent+dash, optional checkbox, text).
TASK_RE = re.compile(r"^(\s*-\s+)(?:\[([ xX])\]\s+)?(.*)$")
# Section heading: "##" + whitespace + a non-blank name. A bare "## " line
# is inert content — the same rule as the board server (lib.js); both
# parsers must see the same tasks.
HEAD_RE = re.compile(r"^##\s+(\S.*?)\s*$")
TODO_FILE = "TODO.md"


def project_dir(name):
    """Resolve project name to ~/agent-task-board/{name}."""
    if not name or not isinstance(name, str):
        raise SystemExit("error: project name required")
    # Unicode letters and digits (including Cyrillic), dash and underscore.
    # re.UNICODE is implicit for str patterns in Python 3.
    if not re.match(r"^[\w-]+$", name, re.UNICODE):
        raise SystemExit("error: invalid project name: only letters, digits, dash, underscore allowed")
    base = os.path.join(os.path.expanduser("~"), "agent-task-board")
    return os.path.join(base, name)


def resolve_file(project_name):
    """Path of the project's task file: ~/agent-task-board/{project}/TODO.md."""
    return os.path.join(project_dir(project_name), TODO_FILE)


def read_lines(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        raw = f.read()
    newline = "\r\n" if "\r\n" in raw else "\n"
    return raw.split(newline), newline


def read_raw(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        return f.read()


def write_lines(path, lines, newline):
    """Write atomically: full content to a temp file, then swap it in.

    Opening the board file directly would truncate it first — a browser
    reading at that moment would see a half-written file, and a failed
    write would lose the board. The temp name is filtered out by the
    server's folder watcher; the swap itself fires the update.
    """
    tmp = path + ".tmp" + str(os.getpid())
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        f.write(newline.join(lines))
    for attempt in range(30):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 29:  # a reader held the file too long
                try:
                    os.unlink(tmp)
                except OSError:
                    pass
                raise
            time.sleep(0.01)


def edit_board(project, plan):
    """Read the file, let `plan` compute the new lines, re-read before
    writing: when the board changed in between (the browser saves at the
    same time), redo the whole plan on fresh lines instead of losing
    that edit.

    plan(lines) -> (rc, new_lines, out); new_lines is None when nothing
    is written (no match / no-op).
    """
    path = find_file(project)
    for _ in range(5):
        lines, newline = read_lines(path)
        raw = newline.join(lines)
        rc, new_lines, out = plan(lines)
        if new_lines is None:
            print(out)
            return rc
        if read_raw(path) != raw:
            continue  # changed while we planned: start over on fresh lines
        write_lines(path, new_lines, newline)
        print(out)
        return 0
    print("error: TODO.md kept changing during the update, run it again")
    return 1


def parse(lines):
    """Return tasks: list of dicts {line, section, text, done}.

    `done` comes from the section alone: a task in Done
    is done, everywhere else it is not.

    A task exists only inside a `## ` section: a `- ` line before the first
    heading is preamble (same rule as the board server).
    """
    tasks = []
    section = ""
    for i, line in enumerate(lines):
        m = HEAD_RE.match(line)
        if m:
            section = m.group(1).strip()
            continue
        m = TASK_RE.match(line)
        if m and section:
            tasks.append({
                "line": i,
                "section": section,
                "text": m.group(3).strip(),
                "done": section.lower() == DONE.lower(),
            })
    return tasks


def plain(line):
    """Normalize a task line to '- text' (drops a legacy checkbox)."""
    m = TASK_RE.match(line)
    return (m.group(1) + m.group(3).strip()) if m else line


def normalize(text):
    text = re.sub(r"[\w:-]*@\S+", "", text)  # drop @tags
    text = re.sub(r"\W+", " ", text.lower())  # keep unicode letters/digits
    return " ".join(text.split())


def active_tasks(tasks):
    """Everything except the Stash section."""
    return [t for t in tasks if t["section"].lower() != STASH.lower()]


def blocked_tasks(tasks):
    return [t for t in tasks if t["section"].lower() == STASH.lower()]


def match(tasks, query):
    """Best fuzzy match of query against task texts. Returns (best, scored)."""
    q = normalize(query)
    if not q:
        return None, []
    scored = []
    for t in tasks:
        n = normalize(t["text"])
        if not n:
            continue
        if n == q:
            score = 1.0
        elif q in n or n in q:
            score = 0.9
        else:
            score = difflib.SequenceMatcher(None, q, n).ratio()
        scored.append((score, t))
    scored.sort(key=lambda s: -s[0])
    if not scored or scored[0][0] < 0.5:
        return None, scored
    # ambiguous: two close contenders at the top
    if len(scored) > 1 and scored[1][0] >= max(0.5, scored[0][0] - 0.15):
        return None, scored
    return scored[0][1], scored


def find_file(project):
    path = resolve_file(project)
    if not os.path.isfile(path):
        sys.exit("error: TODO.md not found in " + os.path.abspath(project_dir(project)))
    return path


def cmd_stats(args):
    path = resolve_file(args.project)
    name = args.project
    if not os.path.isfile(path):
        print("Project: %s\n\nTODO.md not found — no tasks yet." % name)
        return 0
    tasks = parse(read_lines(path)[0])
    active = active_tasks(tasks)
    blocked = blocked_tasks(tasks)

    # state = section (Done section is the only "done" state)
    done = sum(1 for t in active if t["done"])
    in_progress = [t for t in active
                   if not t["done"] and t["section"].lower() == "in progress"]
    backlog = [t for t in active
               if not t["done"] and t["section"].lower() == "backlog"]
    other = [t for t in active if not t["done"] and t not in in_progress
             and t not in backlog]

    print("Project: %s\n" % name)
    print("Tasks: %d total" % len(active))
    print("  \u2705 Done: %d" % done)
    print("  🟡 In Progress: %d" % len(in_progress))
    print("  \u26aa Backlog: %d" % len(backlog))
    seen = []
    for t in other:
        if t["section"] not in seen:
            seen.append(t["section"])
    for s in seen:
        n = sum(1 for t in other if t["section"] == s)
        print("  📋 %s: %d" % (s, n))
    if blocked:
        print("\n🚫 Stash: %d \u2014 not processed by the agent" % len(blocked))
    return 0


def plan_done(lines, text, done):
    """Compute the done/undone move; returns (rc, new_lines, out)."""
    tasks = parse(lines)
    active = active_tasks(tasks)
    best, scored = match(active, text)
    if best is None:
        if not scored:
            return 1, None, "no tasks to match (TODO.md has no active tasks)"
        out = ["ambiguous or no match for: %s" % text]
        for score, t in scored[:5]:
            out.append("  %.2f  %s (%s)" % (score, t["text"], t["section"]))
        b_best, _ = match(blocked_tasks(tasks), text)
        if b_best is not None:
            out.append("note: '%s' matches a Stash task, which the agent "
                       "does not process" % b_best["text"])
        return 2, None, "\n".join(out)
    in_done = best["section"].strip().lower() == DONE.lower()
    if done and in_done:
        return 0, None, "already done: %s" % best["text"]
    if not done and not in_done:
        return 0, None, ("already not done (in '%s'): %s"
                         % (best["section"], best["text"]))

    # state = section: move the line, rewriting it as plain "- text"
    task_line = plain(lines[best["line"]])
    remove_line(lines, best["line"])
    if done:
        insert_task(lines, task_line, DONE, (STASH.lower(),))
        out = "moved to Done: %s" % best["text"]
    else:
        insert_task(lines, task_line, BACKLOG,
                    (IN_PROGRESS.lower(), DONE.lower(), STASH.lower()))
        out = "moved back to Backlog: %s" % best["text"]
    return 0, lines, out


def set_done(args, done):
    return edit_board(args.project, lambda lines: plan_done(lines, args.text, done))


def remove_line(lines, idx):
    """Remove a line, collapsing a double blank it may leave behind."""
    lines.pop(idx)
    if (idx > 0 and idx < len(lines)
            and lines[idx - 1].strip() == ""
            and lines[idx].strip() == ""):
        lines.pop(idx)


def insert_task(lines, task_line, section, create_before, at_top=False):
    """Insert task_line into `section` (by ## heading, case-insensitive).

    The section is created ahead of the first heading named in `create_before`
    (or at the end of the file) when it does not exist yet.
    """
    ip = None
    for i, line in enumerate(lines):
        m = HEAD_RE.match(line)
        if m and m.group(1).strip().lower() == section.lower():
            ip = i
            break
    if ip is None:
        insert = len(lines)
        for i, line in enumerate(lines):
            m = HEAD_RE.match(line)
            if m and m.group(1).strip().lower() in create_before:
                insert = i
                break
        while insert > 0 and lines[insert - 1].strip() == "":
            insert -= 1
            lines.pop(insert)
        lines[insert:insert] = ["", "## " + section, "", task_line, ""]
        return
    end = len(lines)
    for j in range(ip + 1, len(lines)):
        if HEAD_RE.match(lines[j]):
            end = j
            break
    first_task = None
    last_task = None
    for j in range(ip + 1, end):
        if TASK_RE.match(lines[j]):
            if first_task is None:
                first_task = j
            last_task = j
    if at_top:
        if first_task is not None:
            lines.insert(first_task, task_line)
        elif ip + 1 < end and lines[ip + 1].strip() == "":
            # blank line already follows the heading
            lines[ip + 2:ip + 2] = [task_line, ""]
        else:
            # heading directly followed by the next section
            lines[ip + 1:ip + 1] = ["", task_line, ""]
        return
    if last_task is not None:
        lines.insert(last_task + 1, task_line)
    elif ip + 1 < end and lines[ip + 1].strip() == "":
        # blank line already follows the heading
        lines[ip + 2:ip + 2] = [task_line, ""]
    else:
        # heading directly followed by the next section
        lines[ip + 1:ip + 1] = ["", task_line, ""]


def plan_start(lines, text):
    """Compute the move into In Progress; returns (rc, new_lines, out)."""
    tasks = parse(lines)
    active = active_tasks(tasks)
    best, scored = match(active, text)
    if best is None:
        if not scored:
            return 1, None, "no tasks to match (TODO.md has no active tasks)"
        out = ["ambiguous or no match for: %s" % text]
        for score, t in scored[:5]:
            out.append("  %.2f  %s (%s)" % (score, t["text"], t["section"]))
        b_best, _ = match(blocked_tasks(tasks), text)
        if b_best is not None:
            out.append("note: '%s' matches a Stash task, which the agent "
                       "does not process" % b_best["text"])
        return 2, None, "\n".join(out)
    if best["section"].lower() == "in progress":
        return 0, None, "already in In Progress: %s" % best["text"]

    task_line = plain(lines[best["line"]])
    remove_line(lines, best["line"])
    insert_task(lines, task_line, IN_PROGRESS, (DONE.lower(), STASH.lower()))
    return 0, lines, "moved to In Progress: %s" % best["text"]


def plan_add(lines, text, section):
    """Compute the add; returns (rc, new_lines, out)."""
    text = (text or "").strip()
    if not text:
        return 1, None, "text required"
    if "\n" in text or "\r" in text:
        return 1, None, "text must be a single line"
    section = (section or "").strip()
    if not section:
        return 1, None, "section required"
    if "\n" in section or "\r" in section:
        return 1, None, "section must be a single line"
    now = datetime.now(timezone.utc).isoformat()
    insert_task(lines, "- " + text + " @created:" + now, section, (), at_top=True)
    return 0, lines, "added to %s: %s" % (section, text)


def cmd_add(args):
    return edit_board(args.project, lambda lines: plan_add(lines, args.text, args.section))


def cmd_start(args):
    return edit_board(args.project, lambda lines: plan_start(lines, args.text))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="board.py", description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("stats", help="show task stats")
    p.add_argument("--project", default="global")

    p = sub.add_parser("add", help="add a new task to a section")
    p.add_argument("text")
    p.add_argument("--section", default="Backlog")
    p.add_argument("--project", default="global")

    p = sub.add_parser("start", help="move a task to In Progress")
    p.add_argument("text")
    p.add_argument("--project", default="global")

    p = sub.add_parser("done", help="move a task to Done")
    p.add_argument("text")
    p.add_argument("--project", default="global")

    p = sub.add_parser("undone", help="move a task back from Done to Backlog")
    p.add_argument("text")
    p.add_argument("--project", default="global")

    args = ap.parse_args(argv)
    if args.cmd == "stats":
        return cmd_stats(args)
    if args.cmd == "add":
        return cmd_add(args)
    if args.cmd == "start":
        return cmd_start(args)
    return set_done(args, args.cmd == "done")


if __name__ == "__main__":
    sys.exit(main())