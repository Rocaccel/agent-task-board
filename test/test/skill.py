# Tests for the task-board skill script (OpenCode integration). The script
# ships in the repo: skill/task-board/scripts/board.py (override with env
# SKILL_BOARD_PY to test the installed copy; SKILL_INSTALL_DIR points the
# drift check at another install location). Self-contained, no server.
# Run: python test/skill.py
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

REPO_SKILL = pathlib.Path(__file__).resolve().parents[2] / "skill" / "task-board"
BOARD_PY = os.environ.get("SKILL_BOARD_PY") or str(
    REPO_SKILL / "scripts" / "board.py")

# One grammar manifest drives this file: the canonical board
# text below comes from it, and parse() is compared against it directly.
GRAMMAR = json.loads(
    (pathlib.Path(__file__).resolve().parent / "fixtures" / "grammar.json")
    .read_text(encoding="utf-8"))
CANON = next(c["md"] for c in GRAMMAR["cases"]
             if c["name"] == "canonical-sections")

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS " + name)
    else:
        failed += 1
        print("FAIL " + name + ((" | " + str(detail)) if detail else ""))


def run(*args, project=None):
    cmd = [sys.executable, BOARD_PY, *args]
    if project:
        cmd += ["--project", project]
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    return r.returncode, r.stdout + r.stderr


def tree_hashes(root):
    """sha256 per skill file under root, keyed by its relative posix path.
    Generated __pycache__ artifacts are not part of the skill and differ
    between machines by embed path and timestamp."""
    out = {}
    if root.is_dir():
        for p in sorted(root.rglob("*")):
            if not p.is_file() or "__pycache__" in p.parts or p.suffix == ".pyc":
                continue
            out[p.relative_to(root).as_posix()] = hashlib.sha256(
                p.read_bytes()).hexdigest()
    return out


def setup_test_project(base_dir, name, content=None):
    """Create a test project under ~/agent-task-board/."""
    project_dir = base_dir / name
    project_dir.mkdir(parents=True, exist_ok=True)
    if content is None:
        content = CANON
    (project_dir / "TODO.md").write_text(content, encoding="utf-8", newline="\n")
    return project_dir


def main():
    if not os.path.isfile(BOARD_PY):
        print("FAIL skill script not found:", BOARD_PY)
        return 1

    # Use ~/agent-task-board for all test projects
    base_dir = pathlib.Path.home() / "agent-task-board"
    base_dir.mkdir(parents=True, exist_ok=True)

    test_suffix = str(int(__import__('time').time() * 1000))[-6:]
    project_names = {}

    def get_project(name):
        if name not in project_names:
            project_names[name] = "test-" + name + "-" + test_suffix
            setup_test_project(base_dir, project_names[name])
        return project_names[name]

    try:
        # ---- stats ----
        code, out = run("stats", project=get_project("stats"))
        check("stats exit 0", code == 0, code)
        check("stats shows project name", "Project: " + project_names["stats"] in out, out)
        check("stats total excludes Stash",
              "Tasks: 5 total" in out, out)  # 6 tasks - 1 stash
        check("stats done count", "Done: 1" in out, out)
        check("stats in-progress count", "In Progress: 1" in out, out)
        check("stats backlog count", "Backlog: 2" in out, out)
        check("stats extra section listed", "Review: 1" in out, out)
        check("stats stash shown separately and skipped",
              "Stash: 1" in out and "not processed" in out, out)

        # ---- add: create a new task in a section ----
        code, out = run("add", "новая задача", "--section", "Backlog", project=get_project("add"))
        check("add appends to section", code == 0 and "added to Backlog" in out, out)
        project_dir = base_dir / project_names["add"]
        text = (project_dir / "TODO.md").read_text(encoding="utf-8")
        check("add writes task line to file",
              "- новая задача" in text.split("## In Progress")[0], text)
        code, out = run("add", "в кастомную секцию", "--section", "Icebox", project=get_project("add"))
        check("add creates missing section", code == 0
              and "## Icebox" in (project_dir / "TODO.md").read_text(encoding="utf-8"), out)

        # ---- done: fuzzy match, move into the Done section ----
        code, out = run("done", "lint", project=get_project("done"))
        check("done matches substring", code == 0 and "setup lint" in out, out)
        project_dir = base_dir / project_names["done"]
        text = (project_dir / "TODO.md").read_text(encoding="utf-8")
        check("done moves task into Done section",
              "- setup lint @medium" in text.split("## Done")[1]
              and "- setup lint @medium" not in text.split("## Done")[0],
              text)
        check("done writes a plain line, no checkbox",
              "[x]" not in text and "[ ]" not in text, text)
        check("done leaves other lines alone",
              "- write README" in text and "- init repo" in text)
        check("done leaves Stash untouched",
              "- waiting for API keys @high" in text, text)

        code, out = run("done", "setup lint", project=get_project("done"))
        check("done on already-done is a no-op", code == 0 and "already" in out, out)

        # ---- undone: move back from Done to Backlog ----
        code, out = run("undone", "write README", project=get_project("undone"))
        # README sits in Backlog, not Done -> already not done
        check("undone no-op outside Done", code == 0 and "already" in out, out)
        run("done", "write README", project=get_project("undone"))
        code, out = run("undone", "write README", project=get_project("undone"))
        project_dir = base_dir / project_names["undone"]
        text = (project_dir / "TODO.md").read_text(encoding="utf-8")
        back = text.split("## Backlog")[1].split("##")[0]
        check("undone moves task back to Backlog",
              code == 0 and "- write README" in back, out)

        # ---- no match -> exit 2, file untouched ----
        project_dir = base_dir / project_names["undone"]
        before = (project_dir / "TODO.md").read_bytes()
        code, out = run("done", "totally unrelated thing", project=get_project("undone"))
        check("no match exits 2", code == 2, code)
        check("no match prints candidates", "0." in out, out)
        check("no match does not modify file", (project_dir / "TODO.md").read_bytes() == before)

        # ---- Stash refusal: query matches a stash task only ----
        code, out = run("done", "waiting for API keys", project=get_project("stash"))
        check("stash task refused (exit 2)", code == 2, code)
        check("stash refusal explains the rule",
              "Stash task" in out, out)
        project_dir = base_dir / project_names["stash"]
        check("stash refusal leaves file intact", (project_dir / "TODO.md").read_bytes() == before)

        # ---- start: move a task to In Progress ----
        code, out = run("start", "write README", project=get_project("start"))
        project_dir = base_dir / project_names["start"]
        text = (project_dir / "TODO.md").read_text(encoding="utf-8")
        check("start moves task out of Backlog", code == 0
              and "- write README" not in text.split("## In Progress")[0], out)
        check("start appends to In Progress",
              "- build kanban server\n- write README" in text.replace("\r\n", "\n"),
              text)
        check("start keeps other sections intact",
              "- waiting for API keys @high" in text and "- check screenshots" in text)
        code, out = run("start", "write README", project=get_project("start"))
        check("start on already in-progress is a no-op",
              code == 0 and "already" in out, out)
        code, out = run("start", "waiting for API keys", project=get_project("start"))
        check("start refuses stash task", code == 2 and "Stash task" in out, out)
        code, out = run("start", "check screenshots", project=get_project("start"))
        project_dir = base_dir / project_names["start"]
        text = (project_dir / "TODO.md").read_text(encoding="utf-8")
        ip_body = text.split("## In Progress")[1].split("## Done")[0]
        check("start moves task from a custom section",
              code == 0
              and sum(1 for l in ip_body.splitlines() if l.startswith("- ")) == 3
              and "- check screenshots" in ip_body, out)

        # ---- start into a file with no In Progress section ----
        ip_name = get_project("ip")
        ip_dir = base_dir / ip_name
        ip_todo = ip_dir / "TODO.md"
        ip_todo.write_text(
            "# Tasks\n\n## Backlog\n- first task\n\n## Done\n- old task\n",
            encoding="utf-8", newline="\n")
        code, out = run("start", "first task", project=ip_name)
        text = ip_todo.read_text(encoding="utf-8")
        check("start creates In Progress section",
              code == 0 and "## In Progress\n\n- first task\n" in text, out)
        check("start places section before Done",
              text.index("## In Progress") < text.index("## Done"), text)
        check("start keeps a single blank line between sections",
              "\n\n\n" not in text, repr(text))

        # ---- missing file ----
        empty_name = get_project("empty")
        empty_dir = base_dir / empty_name
        (empty_dir / "TODO.md").unlink(missing_ok=True)
        code, out = run("done", "x", project=empty_name)
        check("missing TODO.md exits 1", code == 1, out)
        code, out = run("stats", project=empty_name)
        check("stats on missing file stays friendly",
              code == 0 and "not found" in out, out)

        # ---- CRLF preservation ----
        crlf_name = get_project("crlf")
        crlf_dir = base_dir / crlf_name
        crlf_todo = crlf_dir / "TODO.md"
        crlf_todo.write_bytes(b"# Tasks\r\n\r\n## Backlog\r\n- crlf task\r\n")
        code, out = run("done", "crlf task", project=crlf_name)
        raw = crlf_todo.read_bytes()
        check("CRLF preserved after edit", code == 0 and b"\r\n" in raw, out)
        check("no mixed line endings",
              raw.replace(b"\r\n", b"").find(b"\n") == -1, raw)
        check("CRLF task moved to Done as a plain line",
              b"## Done" in raw and b"- crlf task" in raw
              and b"[ ]" not in raw and b"[x]" not in raw, raw)

        # ---- Cyrillic matching (regression: normalize used to strip non-ASCII) ----
        ru_name = get_project("ru")
        ru_dir = base_dir / ru_name
        ru_todo = ru_dir / "TODO.md"
        ru_todo.write_text(
            "# Задачи\n\n## Backlog\n- переименовать файл проекта\n"
            "- добавить кнопку удаления\n\n## Stash\n- ждать ответа API\n",
            encoding="utf-8", newline="\n")
        code, out = run("done", "переименовать файл", project=ru_name)
        check("russian task matched", code == 0 and "переименовать файл проекта" in out, out)
        check("russian task moved to Done",
              "- переименовать файл проекта"
              in ru_todo.read_text(encoding="utf-8").split("## Done")[1])
        code, out = run("done", "ждать ответа", project=ru_name)
        check("russian stash task refused",
              code == 2 and "Stash task" in out, out)
        code, out = run("stats", project=ru_name)
        check("russian stats with canonical TODO.md",
              code == 0 and "Tasks: 2 total" in out and "Done: 1" in out, out)

        # ---- legacy checkbox lines: still parse, normalized on move ----
        leg_name = get_project("legacy")
        leg_dir = base_dir / leg_name
        leg_todo = leg_dir / "TODO.md"
        leg_todo.write_text(
            "# Tasks\n\n## Backlog\n- [ ] old style task\n\n"
            "## Done\n- [x] old done task\n",
            encoding="utf-8", newline="\n")
        code, out = run("stats", project=leg_name)
        check("legacy checkboxes counted by section",
              code == 0 and "Done: 1" in out and "Backlog: 1" in out, out)
        code, out = run("done", "old style task", project=leg_name)
        text = leg_todo.read_text(encoding="utf-8")
        check("legacy line rewritten plain when moved",
              code == 0 and "- old style task" in text.split("## Done")[1]
              and "- [ ]" not in text, text)

        # ---- atomic write and the re-read race with the browser ----
        spec = importlib.util.spec_from_file_location("board_under_test", BOARD_PY)
        bm = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bm)

        # content goes to a temp file that is swapped in with os.replace
        spy_name = get_project("atomic")
        spy_dir = base_dir / spy_name
        spy_todo = spy_dir / "TODO.md"
        spy_todo.write_text("# Tasks\n\n## Backlog\n- atomic task\n",
                            encoding="utf-8", newline="\n")
        swapped = []
        real_replace = os.replace

        def spy_replace(src, dst):
            swapped.append((src, dst))
            return real_replace(src, dst)

        os.replace = spy_replace
        try:
            bm.write_lines(str(spy_todo),
                           ["# Tasks", "", "## Backlog", "- swapped"], "\n")
        finally:
            os.replace = real_replace
        check("write swaps in a temp file via os.replace",
              len(swapped) == 1 and swapped[0][1] == str(spy_todo)
              and pathlib.Path(swapped[0][0]).name.startswith("TODO.md.tmp"),
              swapped)
        leftovers = [p.name for p in spy_dir.iterdir() if p.name != "TODO.md"]
        check("atomic write leaves no temp file and full content",
              not leftovers
              and spy_todo.read_text(encoding="utf-8")
              == "# Tasks\n\n## Backlog\n- swapped",
              leftovers)

        # a save landing between our read and our write must not be lost
        race_name = get_project("race")
        race_dir = base_dir / race_name
        race_todo = race_dir / "TODO.md"
        race_todo.write_text("# Tasks\n\n## Backlog\n- my task\n",
                             encoding="utf-8", newline="\n")
        appended = []

        def racing_plan(lines):
            if not appended:  # the browser saves while we plan (once)
                appended.append(True)
                with open(race_todo, "a", encoding="utf-8", newline="") as f:
                    f.write("- browser save @low\n")
            return bm.plan_done(lines, "my task", True)

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = bm.edit_board(race_name, racing_plan)
        text = race_todo.read_text(encoding="utf-8")
        check("file saved while planning is re-read, not lost",
              rc == 0 and "- browser save @low" in text
              and "- my task" in text.split("## Done")[1],
              (rc, text, buf.getvalue()))

        # ---- golden grammar fixtures ----
        grammar = GRAMMAR
        for case in grammar["cases"]:
            gname = "gold-" + case["name"]
            gdir = base_dir / gname
            gdir.mkdir(parents=True, exist_ok=True)
            (gdir / "TODO.md").write_text(case["md"], encoding="utf-8", newline="")
            code, out = run("stats", project=gname)
            secs = case["sections"]

            # parse() output itself must equal the manifest: section names,
            # task texts and the done flag, not just the totals. A repeated
            # heading folds into its first occurrence, as on the board.
            newline = "\r\n" if "\r\n" in case["md"] else "\n"
            parsed = bm.parse(case["md"].split(newline))
            got = []
            by_name = {}
            for t in parsed:
                key = t["section"].strip().lower()
                if key not in by_name:
                    by_name[key] = {"name": t["section"], "tasks": []}
                    got.append(by_name[key])
                by_name[key]["tasks"].append(t)
            want = [{"name": s["name"],
                     "tasks": [{"text": t["text"], "done": t["done"]}
                               for t in s["tasks"]]} for s in secs]
            check("grammar parse: " + case["name"],
                  [{"name": g["name"],
                    "tasks": [{"text": t["text"], "done": t["done"]}
                              for t in g["tasks"]]} for g in got] == want,
                  (got, want))

            def count(name):
                return sum(len(s["tasks"]) for s in secs
                           if s["name"].lower() == name)

            total = sum(len(s["tasks"]) for s in secs
                        if s["name"].lower() != "stash")
            want = ["Tasks: %d total" % total,
                    "Done: %d" % count("done"),
                    "In Progress: %d" % count("in progress"),
                    "Backlog: %d" % count("backlog")]
            if count("stash"):
                want.append("Stash: %d" % count("stash"))
            for s in secs:
                n = s["name"].lower()
                if n not in ("done", "in progress", "backlog", "stash"):
                    want.append("%s: %d" % (s["name"], len(s["tasks"])))
            check("grammar stats: " + case["name"],
                  code == 0 and all(w in out for w in want),
                  out)

        # ---- the installed skill copy must not drift from the repo version ----
        # The agent runs the installed copy, so a stale one silently breaks the
        # board commands. SKILL_INSTALL_DIR overrides the default location.
        # Set SKIP_SKILL_DRIFT_CHECK=1 to skip (e.g. when using MCP instead of skill).
        if os.environ.get("SKIP_SKILL_DRIFT_CHECK") not in ("1", "true", "True"):
            install = pathlib.Path(os.environ.get("SKILL_INSTALL_DIR") or
                                   pathlib.Path.home() / ".config" / "opencode" /
                                   "skills" / "task-board")
            if install.is_dir():
                inst = tree_hashes(install)
                rep = tree_hashes(REPO_SKILL)
                extra = sorted(set(inst) - set(rep))
                missing = sorted(set(rep) - set(inst))
                changed = sorted(f for f in set(inst) & set(rep) if inst[f] != rep[f])
                check("installed skill copy matches the repo (no drift)",
                      not extra and not missing and not changed,
                      {"extra": extra, "missing": missing, "changed": changed})
            else:
                check("installed skill copy matches the repo (no drift)", False,
                      "not installed at " + str(install))
        else:
            print("SKIP installed skill copy matches the repo (no drift) — SKIP_SKILL_DRIFT_CHECK set")

        print("\n%d/%d passed" % (passed, passed + failed))
        return 1 if failed else 0
    finally:
        # Cleanup all test projects
        for name in project_names.values():
            p = base_dir / name
            shutil.rmtree(p, ignore_errors=True)
        for case in grammar["cases"]:
            gname = "gold-" + case["name"]
            p = base_dir / gname
            shutil.rmtree(p, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())