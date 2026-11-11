#!/usr/bin/env python3
"""Task board CLI for the OpenCode integration skill.

Commands:
    stats            show task stats for a project (Blocked excluded)
    start <text>     move the matching task to In Progress (before working on it)
    done <text>      move the matching task into the Done section
    undone <text>    move the matching task back from Done to Backlog

Task lines are plain "- text" (no [ ] / [x] checkboxes): the section a task
sits in is its state. Legacy checkbox lines still parse and are rewritten as
plain lines when moved.

All commands take an optional --folder PATH (default: current directory).
The file is edited in place, preserving line endings; the board server's
fs.watch picks the change up and pushes it to the browser over SSE.

Exit codes: 0 = ok, 1 = error (bad input / no match), 2 = ambiguous match
(candidates are printed to stdout).
"""
import argparse
import difflib
import os
import re
import sys

BLOCKED = "blocked"  # section name (case-insensitive) the agent must never touch
DONE = "Done"
BACKLOG = "Backlog"
IN_PROGRESS = "In Progress"
# Plain "- text"; legacy "- [ ] text" / "- [x] text" still parses (groups:
# indent+dash, optional checkbox, text).
TASK_RE = re.compile(r"^(\s*-\s+)(?:\[([ xX])\]\s+)?(.*)$")
TODO_FILE = "TODO.md"


def resolve_file(folder):
    """Path of the project's task file: one fixed name, no legacy fallback."""
    return os.path.join(folder, TODO_FILE)


def read_lines(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        raw = f.read()
    newline = "\r\n" if "\r\n" in raw else "\n"
    return raw.split(newline), newline


def write_lines(path, lines, newline):
    with open(path, "w", encoding="utf-8", newline="") as f:
        f.write(newline.join(lines))


def parse(lines):
    """Return tasks: list of dicts {line, section, text, done}.

    `done` comes from the section alone (rule 2026-11-10): a task in Done
    is done, everywhere else it is not.

    A task exists only inside a `## ` section: a `- ` line before the first
    heading is preamble (same rule as the board server).
    """
    tasks = []
    section = ""
    for i, line in enumerate(lines):
        m = re.match(r"^##\s+(.*)$", line)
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
    """Everything except the Blocked section (rule 2026-11-09)."""
    return [t for t in tasks if t["section"].lower() != BLOCKED]


def blocked_tasks(tasks):
    return [t for t in tasks if t["section"].lower() == BLOCKED]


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


def find_file(folder):
    path = resolve_file(folder)
    if not os.path.isfile(path):
        sys.exit("error: TODO.md not found in " + os.path.abspath(folder))
    return path


def project_name(folder):
    return os.path.basename(os.path.abspath(folder)) or folder


def cmd_stats(args):
    folder = args.folder
    path = resolve_file(folder)
    name = project_name(folder)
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
        print("\n🚫 Blocked: %d \u2014 not processed by the agent" % len(blocked))
    return 0


def set_done(args, done):
    folder = args.folder
    path = find_file(folder)
    lines, newline = read_lines(path)
    tasks = parse(lines)
    active = active_tasks(tasks)
    best, scored = match(active, args.text)
    if best is None:
        if not scored:
            print("no tasks to match (TODO.md has no active tasks)")
            return 1
        print("ambiguous or no match for: %s" % args.text)
        for score, t in scored[:5]:
            print("  %.2f  %s (%s)" % (score, t["text"], t["section"]))
        b_best, _ = match(blocked_tasks(tasks), args.text)
        if b_best is not None:
            print("note: '%s' matches a Blocked task, which the agent "
                  "does not process (rule 2026-11-09)" % b_best["text"])
        return 2
    in_done = best["section"].strip().lower() == DONE.lower()
    if done and in_done:
        print("already done: %s" % best["text"])
        return 0
    if not done and not in_done:
        print("already not done (in '%s'): %s"
              % (best["section"], best["text"]))
        return 0

    # state = section: move the line, rewriting it as plain "- text"
    task_line = plain(lines[best["line"]])
    remove_line(lines, best["line"])
    if done:
        insert_task(lines, task_line, DONE, (BLOCKED,))
        print("moved to Done: %s" % best["text"])
    else:
        insert_task(lines, task_line, BACKLOG,
                    (IN_PROGRESS.lower(), DONE.lower(), BLOCKED))
        print("moved back to Backlog: %s" % best["text"])
    write_lines(path, lines, newline)
    return 0


def remove_line(lines, idx):
    """Remove a line, collapsing a double blank it may leave behind."""
    lines.pop(idx)
    if (idx > 0 and idx < len(lines)
            and lines[idx - 1].strip() == ""
            and lines[idx].strip() == ""):
        lines.pop(idx)


def insert_task(lines, task_line, section, create_before):
    """Insert task_line into `section` (by ## heading, case-insensitive).

    The section is created ahead of the first heading named in `create_before`
    (or at the end of the file) when it does not exist yet.
    """
    ip = None
    for i, line in enumerate(lines):
        m = re.match(r"^##\s+(.*)$", line)
        if m and m.group(1).strip().lower() == section.lower():
            ip = i
            break
    if ip is None:
        insert = len(lines)
        for i, line in enumerate(lines):
            m = re.match(r"^##\s+(.*)$", line)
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
        if re.match(r"^##\s+", lines[j]):
            end = j
            break
    last_task = None
    for j in range(ip + 1, end):
        if TASK_RE.match(lines[j]):
            last_task = j
    if last_task is not None:
        lines.insert(last_task + 1, task_line)
    elif ip + 1 < end and lines[ip + 1].strip() == "":
        # blank line already follows the heading
        lines[ip + 2:ip + 2] = [task_line, ""]
    else:
        # heading directly followed by the next section
        lines[ip + 1:ip + 1] = ["", task_line, ""]


def cmd_start(args):
    path = find_file(args.folder)
    lines, newline = read_lines(path)
    tasks = parse(lines)
    active = active_tasks(tasks)
    best, scored = match(active, args.text)
    if best is None:
        if not scored:
            print("no tasks to match (TODO.md has no active tasks)")
            return 1
        print("ambiguous or no match for: %s" % args.text)
        for score, t in scored[:5]:
            print("  %.2f  %s (%s)" % (score, t["text"], t["section"]))
        b_best, _ = match(blocked_tasks(tasks), args.text)
        if b_best is not None:
            print("note: '%s' matches a Blocked task, which the agent "
                  "does not process (rule 2026-11-09)" % b_best["text"])
        return 2
    if best["section"].lower() == "in progress":
        print("already in In Progress: %s" % best["text"])
        return 0

    task_line = plain(lines[best["line"]])
    remove_line(lines, best["line"])
    insert_task(lines, task_line, IN_PROGRESS, (DONE.lower(), BLOCKED))

    write_lines(path, lines, newline)
    print("moved to In Progress: %s" % best["text"])
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(prog="board.py", description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("stats", help="show task stats")
    p.add_argument("--folder", default=".")

    p = sub.add_parser("start", help="move a task to In Progress")
    p.add_argument("text")
    p.add_argument("--folder", default=".")

    p = sub.add_parser("done", help="move a task to Done")
    p.add_argument("text")
    p.add_argument("--folder", default=".")

    p = sub.add_parser("undone", help="move a task back from Done to Backlog")
    p.add_argument("text")
    p.add_argument("--folder", default=".")

    args = ap.parse_args(argv)
    if args.cmd == "stats":
        return cmd_stats(args)
    if args.cmd == "start":
        return cmd_start(args)
    return set_done(args, args.cmd == "done")


if __name__ == "__main__":
    sys.exit(main())
