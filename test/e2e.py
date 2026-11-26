# E2E test for the task board: click cycles priority, drag between columns,
# reorder within a column, add task, clear-all on Done, SSE push, tabs,
# folder picker, folder creation.
# Self-contained: starts its own server instance on PORT 3011.
# Run: python test/e2e.py   (requires playwright + chromium or Edge)
import msvcrt
import os
import pathlib
import json
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

from playwright.sync_api import sync_playwright

PROJECT = pathlib.Path(__file__).resolve().parents[1]
FOLDER = pathlib.Path(tempfile.gettempdir()) / "task-board-e2e"
PORT = 3011
URL = "http://localhost:%d/?folder=%s" % (PORT, urllib.parse.quote(str(FOLDER)))
# skill script ships in the repo (override with env SKILL_BOARD_PY to test
# the installed copy)
BOARD_PY = os.environ.get("SKILL_BOARD_PY") or str(
    pathlib.Path(__file__).resolve().parents[1] /
    "skill" / "task-board" / "scripts" / "board.py")

CANON = """# Tasks

## Backlog
- Alpha @high
- Beta @low

## In Progress
- Gamma @medium

## Done
- Delta

## Blocked
- Epsilon @agent:designer
"""

DRAG_JS = """([srcText, dstSection, frac]) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(srcText));
  if (!src) return 'source task not found: ' + srcText;
  const dst = document.querySelector('.list[data-section="' + dstSection + '"]');
  if (!dst) return 'target list not found: ' + dstSection;
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const r = dst.getBoundingClientRect();
  const y = r.top + r.height * frac;
  dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 10 }));
  dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 10 }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'ok';
}"""

# Drag a card and drop it back on its own spot (same index): no move is
# posted, so nothing re-renders — the card must still lose its dimming.
DRAG_SAME_JS = """(text) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(text));
  if (!src) return 'source task not found: ' + text;
  const list = src.closest('.list');
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const r = list.getBoundingClientRect();
  list.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 1, clientX: r.left + 10 }));
  list.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: r.top + 1, clientX: r.left + 10 }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return src.classList.contains('dragging') ? 'still dimmed' : 'ok';
}"""

# Drag a project tab onto the left/right half of another one: the strip
# reorders in localStorage, no request is sent.
TAB_DRAG_JS = """([fromName, toName, side]) => {
  const strip = document.getElementById('tab-list');
  const tabs = [...strip.querySelectorAll('.tab')];
  const src = tabs.find((t) => t.textContent.includes(fromName));
  const dst = tabs.find((t) => t.textContent.includes(toName));
  if (!src) return 'source tab not found: ' + fromName;
  if (!dst) return 'target tab not found: ' + toName;
  const dt = new DataTransfer();
  const r = dst.getBoundingClientRect();
  const x = side === 'before' ? r.left + 4 : r.right - 4;
  const y = r.top + r.height / 2;
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  strip.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  strip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  return 'ok';
}"""

# Drag a card over a column without dropping it: the board must mark the
# insertion slot with a line, and clear it when the drag ends.
MARKER_JS = """([srcText, dstSection, frac]) => {
  const src = [...document.querySelectorAll('.task')]
    .find((t) => t.textContent.includes(srcText));
  if (!src) return 'source task not found: ' + srcText;
  const dst = document.querySelector('.list[data-section="' + dstSection + '"]');
  if (!dst) return 'target list not found: ' + dstSection;
  const dt = new DataTransfer();
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  const r = dst.getBoundingClientRect();
  const y = r.top + r.height * frac;
  dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y, clientX: r.left + 10 }));
  const line = document.querySelector('.drop-line');
  if (!line) return 'no marker';
  const info = {
    inTarget: line.parentElement === dst,
    height: Math.round(line.getBoundingClientRect().height),
    at: [...dst.children].indexOf(line),
  };
  src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  info.goneAfterDragEnd = !document.querySelector('.drop-line');
  return info;
}"""

results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + ((" | " + str(detail)) if detail and not cond else ""))


def read_todo():
    """Read the board file; retry while an atomic rename swap locks it."""
    for _ in range(100):
        try:
            return (FOLDER / "TODO.md").read_text(encoding="utf-8")
        except PermissionError:
            time.sleep(0.02)
    raise AssertionError("TODO.md stayed locked for reading")


def write_todo(text):
    """Write the board file; retry while an atomic rename swap locks it."""
    for _ in range(100):
        try:
            (FOLDER / "TODO.md").write_text(
                text, encoding="utf-8", newline="\n")
            return
        except PermissionError:
            time.sleep(0.02)
    raise AssertionError("TODO.md stayed locked for writing")


def post_raw(payload, origin=None, ctype="application/json"):
    """POST to the board API bypassing the browser, to probe request guards."""
    headers = {"Content-Type": ctype}
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request(
        "http://localhost:%d/api/board" % PORT,
        data=payload.encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except OSError:
        # the connection died before any response: never a valid status
        return 0


def wait_file(marker, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if marker in read_todo():
            return True
        time.sleep(0.1)
    return False


def section_text(name):
    txt = read_todo()
    if "## " + name + "\n" not in txt:
        return ""
    return txt.split("## " + name + "\n")[1].split("## ")[0]


def wait_section(name, marker, timeout=4.0):
    """Poll until `marker` shows up inside the named section."""
    end = time.time() + timeout
    while time.time() < end:
        if marker in section_text(name):
            return True
        time.sleep(0.1)
    return False


def section_line(section, needle):
    for line in section_text(section).splitlines():
        if needle in line:
            return line.strip()
    return ""


def wait_line(section, needle, expected, timeout=4.0):
    """Poll until the section's line containing `needle` equals `expected`."""
    end = time.time() + timeout
    while time.time() < end:
        if section_line(section, needle) == expected:
            return True
        time.sleep(0.1)
    return False


def api_state(port):
    """GET /api/state — live watchers and SSE connections of the server."""
    with urllib.request.urlopen(
            "http://localhost:%d/api/state" % port, timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))


def sse_open(port, folder):
    """Open a raw SSE stream and wait for its first board event."""
    req = urllib.request.Request(
        "http://localhost:%d/events?folder=%s"
        % (port, urllib.parse.quote(str(folder))))
    resp = urllib.request.urlopen(req, timeout=5)
    try:
        while True:
            line = resp.readline()
            if not line:
                raise RuntimeError("SSE stream closed before the board event")
            if line.startswith(b"data:"):
                return resp
    except Exception:
        resp.close()
        raise


def main():
    FOLDER.mkdir(parents=True, exist_ok=True)
    write_todo(CANON)
    # clean leftovers of previous runs
    if (FOLDER / "created-in-test").exists():
        shutil.rmtree(FOLDER / "created-in-test")

    env = dict(os.environ, PORT=str(PORT), MAX_SSE_CLIENTS="5")
    srv = subprocess.Popen(["node", "server.js"], cwd=PROJECT, env=env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.0)
    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(channel="msedge")
            except Exception as e:
                print("msedge unavailable (%s), trying bundled chromium" % e)
                browser = p.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.goto(URL)
            page.wait_for_selector(".task")

            # 1. click cycles the priority tag smallest -> largest and wraps;
            #    no auto-sort any more
            #    (Alpha @high -> none -> @low -> @mid -> @high -> none)
            #    pause after each update: the board swallows card clicks for
            #    250 ms after a mutation (double-click protection)
            page.locator(".task", has_text="Alpha").first.click()
            check("click cycles @high -> none",
                  wait_line("Backlog", "Alpha", "- Alpha"),
                  section_line("Backlog", "Alpha"))
            time.sleep(0.3)
            page.locator(".task", has_text="Alpha").first.click()
            check("click cycles none -> @low",
                  wait_line("Backlog", "Alpha", "- Alpha @low"),
                  section_line("Backlog", "Alpha"))
            time.sleep(0.3)
            page.locator(".task", has_text="Alpha").first.click()
            check("click cycles @low -> @mid",
                  wait_line("Backlog", "Alpha", "- Alpha @mid"),
                  section_line("Backlog", "Alpha"))
            time.sleep(0.3)
            page.locator(".task", has_text="Alpha").first.click()
            check("click cycles @mid -> @high",
                  wait_line("Backlog", "Alpha", "- Alpha @high"),
                  section_line("Backlog", "Alpha"))
            time.sleep(0.3)
            page.locator(".task", has_text="Alpha").first.click()
            cycled_back = wait_line("Backlog", "Alpha", "- Alpha")
            txt = read_todo()
            bl = section_text("Backlog")
            alpha_line = next((l for l in bl.splitlines() if "Alpha" in l), "")
            check("full cycle returns to none, no checkbox anywhere",
                  cycled_back and "[x]" not in txt and "[ ]" not in txt,
                  alpha_line)
            check("no auto-sort: column order stays as-is",
                  bl.index("Alpha") < bl.index("Beta"), bl)

            # 1b. dragging a card over a column marks the insertion slot with
            #     a line, and the mark goes away when the drag ends
            mark = page.evaluate(MARKER_JS, ["Alpha", "In Progress", 0.99])
            check("dragging a card over a column shows the insertion marker",
                  isinstance(mark, dict) and mark["height"] >= 1, mark)
            check("insertion marker sits inside the target column",
                  isinstance(mark, dict) and mark["inTarget"], mark)
            check("insertion marker disappears when the drag ends",
                  isinstance(mark, dict) and mark["goneAfterDragEnd"], mark)

            # 2. manual sort button sits right of + and re-orders the column
            head = page.evaluate(
                """() => [...document.querySelectorAll(
                    '.col[data-section="Backlog"] .h2-right > *')]
                    .map((e) => e.className)""")
            check("sort button sits right of +",
                  head == ["add-btn", "sort-btn", "count"], head)
            page.locator('.sort-btn[data-section="Backlog"]').click()
            time.sleep(0.6)
            bl = section_text("Backlog")
            check("sort button re-orders the column by priority",
                  bl.index("Beta") < bl.index("Alpha"), bl)

            # 3. dropping a card back on its own spot is a no-op: without a
            #     re-render the card must not stay dimmed as if still dragged
            res = page.evaluate(DRAG_SAME_JS, "Beta")
            check("same-spot drop leaves the card undimmed", res == "ok", res)

            # 4. clear button on Done sits between + and ⇅; nowhere else
            head = page.evaluate(
                """() => [...document.querySelectorAll(
                    '.col[data-section="Done"] .h2-right > *')]
                    .map((e) => e.className)""")
            check("clear button sits between + and ⇅ on Done",
                  head == ["add-btn", "clear-btn", "sort-btn", "count"], head)
            check("clear button only on Done",
                  page.locator('.col[data-section="Backlog"] .clear-btn').count() == 0)

            # 5. the confirm modal cancels the clear; accepting empties Done,
            #     the section header must stay for later moves into Done
            page.locator('.clear-btn[data-section="Done"]').click()
            page.wait_for_selector("#confirm-modal:not([hidden])")
            check("dismissed confirm keeps completed tasks",
                  "Delta" in section_text("Done"), section_text("Done"))
            page.click("#confirm-cancel")
            page.wait_for_selector("#confirm-modal", state="hidden")
            page.locator('.clear-btn[data-section="Done"]').click()
            page.wait_for_selector("#confirm-modal:not([hidden])")
            page.click("#confirm-ok")
            end = time.time() + 4
            while time.time() < end and section_text("Done").strip():
                time.sleep(0.1)
            txt = read_todo()
            check("clear removes every completed task, section stays",
                  "## Done" in txt and section_text("Done").strip() == "",
                  section_text("Done"))
            time.sleep(0.3)
            check("Done column empty on the board",
                  page.locator('.list[data-section="Done"] .task').count() == 0)

            # 6. drag Backlog/Alpha to the top of In Progress
            res = page.evaluate(DRAG_JS, ["Alpha", "In Progress", 0.0])
            check("drag across columns",
                  res == "ok" and wait_section("In Progress", "- Alpha"), res)
            time.sleep(0.3)
            ip = section_text("In Progress")
            check("dropped task is first in target column", ip.index("Alpha") < ip.index("Gamma"), ip)

            # 7. reorder within In Progress: move Alpha (now first) to the end
            res = page.evaluate(DRAG_JS, ["Alpha", "In Progress", 0.99])
            time.sleep(0.4)
            ip = section_text("In Progress")
            check("reorder within column", res == "ok" and ip.index("Gamma") < ip.index("Alpha"), ip)

            # 8. drag to Done: state follows the column, line stays plain
            res = page.evaluate(DRAG_JS, ["Gamma", "Done", 0.0])
            check("drop into Done moves task into Done section",
                  res == "ok" and wait_section("Done", "- Gamma")
                  and "[x]" not in read_todo(),
                  res)
            time.sleep(0.3)

            # 9. drag out of Blocked into Backlog, then into Blocked
            res = page.evaluate(DRAG_JS, ["Epsilon", "Backlog", 0.0])
            time.sleep(0.4)
            check("drag out of Blocked", res == "ok" and "Epsilon" in section_text("Backlog"), res)
            res = page.evaluate(DRAG_JS, ["Beta", "Blocked", 0.0])
            time.sleep(0.4)
            check("drop into Blocked", res == "ok" and "Beta" in section_text("Blocked"), res)

            # 10. add task: the form is hidden, "+" next to the counter opens it
            add_btn = page.locator('.add-btn[data-section="Backlog"]')
            form = page.locator('.add[data-section="Backlog"] input')
            check("add form hidden until + is clicked",
                  page.locator('.add[data-section="Backlog"]').is_hidden())
            add_btn.click()
            check("+ button opens the add form", form.is_visible())
            check("add input caps a card at 600 chars",
                  form.get_attribute("maxlength") == "600",
                  form.get_attribute("maxlength"))
            form.fill("Fresh task from UI")
            form.press("Enter")
            check("add task writes to file", wait_file("- Fresh task from UI"))
            time.sleep(0.3)
            check("added task visible on board",
                  page.locator(".task", has_text="Fresh task from UI").count() == 1)

            # 11. delete button removes the task from file and board
            add_btn.click()
            form.fill("Doomed to die")
            form.press("Enter")
            check("pre-delete: task added", wait_file("- Doomed to die"))
            time.sleep(0.3)
            doomed = page.locator(".task", has_text="Doomed to die")
            doomed.hover()
            doomed.locator(".del").click()
            try:
                page.locator(".task", has_text="Doomed to die").wait_for(
                    state="detached", timeout=4000)
                gone_ui = True
            except Exception:
                gone_ui = False
            check("delete button removes task from board", gone_ui)
            check("delete removes task from file",
                  "Doomed to die"
                  not in read_todo())

            # 12. a double-click on x must delete exactly one task, not two;
            #      the bystander sits after the victim so a stale second
            #      delete would silently remove it too
            add_btn.click()
            form.fill("Double click victim")
            form.press("Enter")
            check("pre-dblclick: task added", wait_file("- Double click victim"))
            add_btn.click()
            form.fill("Double click bystander")
            form.press("Enter")
            check("pre-dblclick: bystander added",
                  wait_file("- Double click bystander"))
            time.sleep(0.3)
            victim = page.locator(".task", has_text="Double click victim")
            victim.hover()
            box = victim.locator(".del").bounding_box()
            cnt_before = page.locator('.list[data-section="Backlog"] .task').count()
            page.mouse.dblclick(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            time.sleep(1.0)
            cnt_after = page.locator('.list[data-section="Backlog"] .task').count()
            txt = read_todo()
            check("double-click deletes exactly one task",
                  cnt_after == cnt_before - 1
                  and "Double click victim" not in txt
                  and "Double click bystander" in txt,
                  "%d -> %d" % (cnt_before, cnt_after))

            # 13. a mutation carrying a stale rev must be refused with 409
            #      plus the current board, leaving the file untouched —
            #      the raw branch lives in test/api.py, here is the client
            #      side of it
            # the same staleness through the UI: type into the add form, let
            # the file change outside (the SSE update queues behind the open
            # form), submit — the client auto-retries once on 409 for 'add',
            # adopts the fresh board and saves the typed text
            add_btn.click()
            form.fill("Typed before the external change")
            write_todo(read_todo().replace(
                "## Backlog\n", "## Backlog\n- External before 409\n", 1))
            time.sleep(1.0)  # the SSE update arrives and is queued
            form.press("Enter")
            time.sleep(1.0)  # auto-retry happens here
            check("UI 409 auto-retries add and saves typed text",
                  wait_file("- Typed before the external change")
                  and page.locator(
                      ".task", has_text="External before 409").count() == 1)

            # 14-16. request guards, Host rule, folder wording and newline
            #        section names moved to test/api.py (no browser needed)

            # 17. inline edit: pencil opens textarea, Escape cancels, Enter saves
            fresh = page.locator(".task", has_text="Fresh task from UI")
            fresh.hover()
            fresh.locator(".edit-btn").click()
            edit_input = page.locator(".task textarea.edit")
            edit_input.wait_for(timeout=3000)
            check("pencil opens inline editor",
                  edit_input.input_value() == "Fresh task from UI",
                  edit_input.input_value())
            check("edit textarea caps a card at 600 chars",
                  edit_input.evaluate("el => el.maxLength") == 600,
                  edit_input.evaluate("el => el.maxLength"))
            edit_input.press("Escape")
            check("Escape cancels edit",
                  page.locator(".task textarea.edit").count() == 0
                  and page.locator(".task", has_text="Fresh task from UI").count() == 1)
            fresh = page.locator(".task", has_text="Fresh task from UI")
            fresh.hover()
            fresh.locator(".edit-btn").click()
            page.locator(".task textarea.edit").fill("Fresh task from UI v2")
            page.locator(".task textarea.edit").press("Enter")
            check("Enter saves edit to file", wait_file("Fresh task from UI v2"))
            try:
                page.locator(".task", has_text="Fresh task from UI v2").wait_for(timeout=4000)
                edited_ui = True
            except Exception:
                edited_ui = False
            check("edited task visible on board", edited_ui)

            # 18. edit field grows to fit a long text (wraps, no single line)
            long_text = ("очень длинная задача для проверки переноса " * 6).strip()
            add_btn.click()
            form.fill(long_text)
            form.press("Enter")
            check("long task added", wait_file(long_text[:30]))
            time.sleep(0.3)
            long_card = page.locator(".task", has_text=long_text[:30])
            long_card.hover()
            long_card.locator(".edit-btn").click()
            long_ta = page.locator(".task textarea.edit")
            long_ta.wait_for(timeout=3000)
            box = long_ta.bounding_box()
            check("edit field grows to fit long text",
                  box and box["height"] > 40, box and box["height"])
            long_ta.press("Escape")

            # 19. SSE: file change made externally appears without reload
            txt = read_todo()
            write_todo(txt.replace(
                "## Backlog\n", "## Backlog\n- External push @high\n", 1))
            try:
                page.locator(".task", has_text="External push").wait_for(timeout=4000)
                check("SSE pushes external edit to browser", True)
            except Exception as e:
                check("SSE pushes external edit to browser", False, e)

            # a transient lock on the file must not blank the board: hold a
            # byte-range lock on byte 0, change the file through a second
            # handle so the watcher fires while every read fails, and require
            # the last good board to stay on screen until the lock drops
            locked = False
            whole = (FOLDER / "TODO.md").read_bytes()
            changed = whole.replace(
                b"## Backlog\n", b"## Backlog\n- Changed under lock @low\n", 1)
            with open(FOLDER / "TODO.md", "r+b") as lf:
                lf.seek(0)
                try:
                    msvcrt.locking(lf.fileno(), msvcrt.LK_NBLCK, 1)
                    locked = True
                except OSError as e:
                    check("locked file read keeps the board on screen", False, e)
                if locked:
                    # byte 0 stays locked, bytes 1.. are free to rewrite:
                    # the closed second handle fires the folder watcher
                    with open(FOLDER / "TODO.md", "r+b") as w:
                        w.seek(1)
                        w.write(changed[1:])
                        w.flush()
                    time.sleep(1.5)  # debounce 80ms + the retry window
                    on_screen = page.locator(
                        ".task", has_text="External push").count() == 1
                    no_vanish = "not found" not in page.locator(
                        "#notice").inner_text()
                    check("locked file read keeps the board on screen",
                          on_screen and no_vanish, (on_screen, no_vanish))
                    lf.seek(0)
                    msvcrt.locking(lf.fileno(), msvcrt.LK_UNLCK, 1)
            # recovery: once the lock is gone the next external change lands
            txt = read_todo()
            write_todo(txt.replace(
                "## Backlog\n", "## Backlog\n- Lock recovered @low\n", 1))
            try:
                page.locator(".task", has_text="Lock recovered").wait_for(timeout=4000)
                check("board updates after the lock drops", True)
            except Exception as e:
                check("board updates after the lock drops", False, e)

            # 20. an external update must not wipe an open editor
            edit_card = page.locator(".task", has_text="Fresh task from UI").first
            edit_card.hover()
            edit_card.locator(".edit-btn").click()
            ta = page.locator("textarea.edit")
            ta.wait_for(timeout=3000)
            ta.fill("набранный текст не должен исчезнуть")
            txt = read_todo()
            write_todo(txt.replace(
                "## Backlog\n", "## Backlog\n- during edit @low\n", 1))
            time.sleep(1.0)
            still_there = (page.locator("textarea.edit").count() == 1
                           and page.locator("textarea.edit").input_value()
                           == "набранный текст не должен исчезнуть")
            check("external update keeps the open editor intact", still_there)
            ta.press("Escape")
            time.sleep(0.5)
            check("queued update applies after editor closes",
                  page.locator(".task", has_text="during edit").count() == 1)

            # 21. stats chips reflect counts
            stats = page.locator("#stats").inner_text()
            check("stats chips rendered", "Total" in stats and "Blocked" in stats, stats)

            # ---------- tabs & folder picker ----------

            # a second project to open; it has only two sections, one of them
            # named "done" in lowercase, to exercise section-name matching —
            # and a repeated "## Backlog" heading whose tasks must not vanish
            (FOLDER / "sub").mkdir(exist_ok=True)
            (FOLDER / "sub" / "TODO.md").write_text(
                "# Tasks\n\n## Backlog\n- Sub task @medium\n\n"
                "## done\n- Finished earlier @low\n\n"
                "## Backlog\n- Also in backlog @high\n",
                encoding="utf-8", newline="\n")

            # 22. "+" opens the picker, it lists drives and folders
            page.click("#add-tab")
            page.wait_for_selector("#picker .prow")
            check("picker opens with drive chips", page.locator("#drives .drive").count() >= 1)
            check("picker starts at parent of active tab",
                  page.input_value("#picker-path").lower() == str(FOLDER.parent).lower(),
                  page.input_value("#picker-path"))

            # 23. navigate into folder -> select it -> second tab opens
            page.locator(".prow", has_text="task-board-e2e").first.click()
            page.wait_for_function(
                "document.querySelector('#picker-path').value.toLowerCase().endsWith('task-board-e2e')")
            page.locator(".prow", has_text="sub").first.click()
            page.wait_for_function(
                "document.querySelector('#picker-path').value.toLowerCase().endsWith('sub')")
            check("picker follows navigation",
                  page.input_value("#picker-path").lower().endswith("\\sub"),
                  page.input_value("#picker-path"))
            page.click("#picker-open")
            try:
                page.locator(".task", has_text="Sub task").wait_for(timeout=4000)
                check("new tab opens and shows its board", True)
            except Exception as e:
                check("new tab opens and shows its board", False, e)
            check("two tabs, new one active",
                  page.locator("#tab-list .tab").count() == 2
                  and page.locator(".tab.active .name").inner_text() == "sub")

            # 24. this project has only Backlog + lowercase "done": the board
            #      draws those two and no phantom canonical columns, stats and
            #      clear button treat "done" as the Done column
            check("project renders only its own sections",
                  page.locator("#board .col").count() == 2,
                  page.locator("#board .col").count())
            stats_sub = page.locator("#stats").inner_text()
            check("stats count lowercase done section as Done",
                  "Done 1" in stats_sub, stats_sub)
            check("clear button on the lowercase done column",
                  page.locator('.col[data-section="done"] .clear-btn').count() == 1
                  and page.locator('.col[data-section="Done"]').count() == 0)
            r = post_raw(json.dumps({"folder": str(FOLDER / "sub"),
                                     "action": "add", "section": "Done",
                                     "text": "Lands in lowercase section"}))
            sub_txt = (FOLDER / "sub" / "TODO.md").read_text(encoding="utf-8")
            check("API resolves Done to the lowercase done section",
                  r == 200 and "## Done" not in sub_txt
                  and "Lands in lowercase section" in sub_txt.split("## done")[1],
                  sub_txt)

            # 25. the file repeats "## Backlog": its second batch of tasks
            #      must show up in the one Backlog column, and the next
            #      rewrite must leave a single heading behind
            check("tasks from a duplicate section stay on the board",
                  page.locator('.list[data-section="Backlog"] .task').count() == 2
                  and page.locator(".task", has_text="Also in backlog").count() == 1,
                  page.locator('.list[data-section="Backlog"] .task').count())
            r = post_raw(json.dumps({"folder": str(FOLDER / "sub"),
                                     "action": "add", "section": "Backlog",
                                     "text": "After the merge"}))
            sub_txt = (FOLDER / "sub" / "TODO.md").read_text(encoding="utf-8")
            check("rewrite collapses the duplicate heading",
                  r == 200 and sub_txt.count("## Backlog") == 1
                  and "Also in backlog" in sub_txt and "After the merge" in sub_txt,
                  sub_txt)

            # 26. tabs and active tab survive reload
            page.reload()
            page.wait_for_selector(".task")
            check("tabs persist after reload", page.locator("#tab-list .tab").count() == 2)
            check("active tab restored after reload",
                  page.locator(".tab.active .name").inner_text() == "sub"
                  and page.locator(".task", has_text="Sub task").count() == 1)

            # 27. the URL is the single source of the active project: a
            #      stale tb-active must neither steer a bare reload nor be
            #      written back by the app
            page.evaluate(
                "() => localStorage.setItem('tb-active', "
                + json.dumps(str(FOLDER / "sub")) + ")")
            page.evaluate("""() => {
                const u = new URL(location.href);
                u.searchParams.delete('folder');
                history.replaceState(null, '', u);
            }""")
            page.reload()
            page.wait_for_selector("#tab-list .tab")
            check("bare reload opens the first tab, tb-active ignored",
                  page.locator(".tab.active .name").inner_text() == "task-board-e2e",
                  page.locator(".tab.active .name").inner_text())
            page.locator(".tab", has_text="sub").click()
            check("tb-active stays unread after a tab switch",
                  page.evaluate("localStorage.getItem('tb-active')") is None,
                  page.evaluate("localStorage.getItem('tb-active')"))

            # 28. switching tabs changes board and URL
            page.locator('.tab[data-i="0"]').click()
            try:
                page.locator(".task", has_text="Fresh task from UI").wait_for(timeout=4000)
                check("switch back to first tab", True)
            except Exception as e:
                check("switch back to first tab", False, e)
            from urllib.parse import urlparse, parse_qs
            active_url = parse_qs(urlparse(page.url).query).get("folder", [""])[0]
            check("URL follows active tab", active_url == str(FOLDER), active_url)

            # 28b. dragging a tab along the strip changes the tab order and
            #      nothing else: the active project and the URL stay put
            res = page.evaluate(TAB_DRAG_JS, ["sub", "task-board-e2e", "before"])
            time.sleep(0.3)
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("dragging a tab before another reorders the strip",
                  res == "ok" and names == ["sub", "task-board-e2e"], (res, names))
            check("tab reorder keeps the active project",
                  page.locator(".tab.active .name").inner_text() == "task-board-e2e"
                  and page.locator(".task", has_text="Fresh task from UI").count() == 1,
                  page.locator(".tab.active .name").inner_text())
            saved_tabs = page.evaluate("JSON.parse(localStorage.getItem('tb-tabs'))")
            check("tab order is saved",
                  [p.replace("\\", "/").rstrip("/").split("/")[-1] for p in saved_tabs]
                  == ["sub", "task-board-e2e"], saved_tabs)
            page.reload()
            page.wait_for_selector("#tab-list .tab")
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("tab order survives reload", names == ["sub", "task-board-e2e"], names)
            res = page.evaluate(TAB_DRAG_JS, ["sub", "task-board-e2e", "after"])
            time.sleep(0.3)
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("dragging a tab to the end restores the order",
                  res == "ok" and names == ["task-board-e2e", "sub"], (res, names))

            # 28c. the ✕ stays hidden until hover even on the active tab, and
            #      it overlays the label instead of shifting the centred text
            page.mouse.move(5, 400)
            time.sleep(0.2)
            x_opacity = lambda: page.evaluate(
                "() => getComputedStyle(document.querySelector('.tab.active .x')).opacity")
            label_box = lambda: page.evaluate(
                """() => { const r = document.querySelector('.tab.active .name')
                     .getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }""")
            before_box = label_box()
            check("close ✕ hidden on the active tab until hover",
                  x_opacity() == "0", x_opacity())
            page.locator(".tab.active").hover()
            time.sleep(0.2)
            check("hover reveals the close ✕", x_opacity() == "1", x_opacity())
            check("close ✕ does not shift the tab label",
                  label_box() == before_box, (before_box, label_box()))
            check("tab label is centred",
                  page.evaluate(
                      "() => getComputedStyle(document.querySelector('.tab.active .name')).textAlign")
                  == "center")
            centre_delta = page.evaluate(
                """() => {
                  const tab = document.querySelector('.tab.active');
                  const label = tab.querySelector('.name');
                  const t = tab.getBoundingClientRect();
                  const l = label.getBoundingClientRect();
                  return Math.abs((l.left + l.width / 2) - (t.left + t.width / 2));
                }""")
            check("tab label sits in the middle of the tab",
                  centre_delta <= 1, round(centre_delta, 1))
            page.mouse.move(5, 400)

            # 29. Phase 3: skill script edits TODO.md -> browser updates over SSE
            if not os.path.isfile(BOARD_PY):
                print("SKIP skill script not installed:", BOARD_PY)
            else:
                r = subprocess.run(
                    [sys.executable, BOARD_PY, "done", "External push",
                     "--folder", str(FOLDER)],
                    capture_output=True, text=True, encoding="utf-8")
                check("skill /done moves task to Done",
                      r.returncode == 0
                      and "External push" in section_text("Done"),
                      r.stdout + r.stderr)
                try:
                    page.locator('.list[data-section="Done"] .task',
                                 has_text="External push").wait_for(timeout=4000)
                    check("skill edit reaches browser over SSE", True)
                except Exception as e:
                    check("skill edit reaches browser over SSE", False, e)
                r = subprocess.run(
                    [sys.executable, BOARD_PY, "stats", "--folder", str(FOLDER)],
                    capture_output=True, text=True, encoding="utf-8")
                check("skill stats reads the open project",
                      r.returncode == 0
                      and "Project: task-board-e2e" in r.stdout
                      and "not processed" in r.stdout,
                      r.stdout)

            # 30. manual path input: duplicate folder activates existing tab
            page.click("#add-tab")
            page.wait_for_selector("#picker-path")
            page.fill("#picker-path", str(FOLDER))
            page.click("#picker-go")
            time.sleep(0.4)
            page.click("#picker-open")
            check("manual path activates existing tab (no duplicate)",
                  page.locator("#tab-list .tab").count() == 2
                  and page.locator(".tab.active .name").inner_text() == "task-board-e2e",
                  page.locator(".tab.active .name").inner_text())

            # 31. closing a tab asks first: a stray ✕ click keeps the project
            page.locator(".tab.active .x").click()
            page.wait_for_selector("#confirm-modal:not([hidden])")
            check("dismissed close confirm keeps the tab",
                  page.locator("#tab-list .tab").count() == 2
                  and page.locator(".tab.active .name").inner_text() == "task-board-e2e",
                  page.locator("#tab-list .tab").count())
            page.click("#confirm-cancel")
            page.wait_for_selector("#confirm-modal", state="hidden")
            page.locator(".tab.active .x").click()
            page.wait_for_selector("#confirm-modal:not([hidden])")
            page.click("#confirm-ok")
            try:
                page.locator(".task", has_text="Sub task").wait_for(timeout=4000)
                neighbor_ok = True
            except Exception:
                neighbor_ok = False
            check("closing active tab activates neighbor",
                  page.locator("#tab-list .tab").count() == 1 and neighbor_ok)
            page.locator(".tab.active .x").click()
            page.wait_for_selector("#confirm-modal:not([hidden])")
            page.click("#confirm-ok")
            check("empty state after closing last tab",
                  page.locator("#empty-add").count() == 1)
            check("SSE dot hidden without project", page.locator("#conn").is_hidden())

            # 32. empty state button opens the picker, Escape closes it
            page.click("#empty-add")
            page.wait_for_selector("#picker .prow", state="attached")
            opened = not page.locator("#picker").is_hidden()
            page.keyboard.press("Escape")
            time.sleep(0.2)
            check("empty-state button opens picker, Escape closes",
                  opened and page.locator("#picker").is_hidden())

            # 33. F5 after closing the last tab must stay empty —
            # stale pre-tabs keys used to resurrect a closed project
            page.evaluate("""() => {
                localStorage.setItem('tb-folder', 'C:/legacy/tb2');
                localStorage.setItem('tb-active', 'C:/legacy/tb2');
            }""")
            page.reload()
            time.sleep(0.3)
            check("F5 after closing last tab stays empty",
                  page.locator("#empty-add").count() == 1,
                  page.locator("#tab-list .tab").count())

            # 34. a stale ?folder= left in the URL must NOT resurrect a
            # closed project on reload (another board tab's F5 used to)
            page.evaluate(
                """() => {
                    const u = new URL(location.href);
                    u.searchParams.set('folder', 'C:/legacy/tb2');
                    history.replaceState(null, '', u);
                }""")
            page.reload()
            time.sleep(0.3)
            check("stale folder param in URL does not resurrect on F5",
                  page.locator("#empty-add").count() == 1
                  and page.locator("#tab-list .tab").count() == 0,
                  page.locator("#tab-list .tab").count())

            # 35. create a new folder from the picker, open it as project
            page.click("#empty-add")
            page.wait_for_selector("#picker-path")
            page.fill("#picker-path", str(FOLDER))
            page.click("#picker-go")
            page.wait_for_function(
                "p => document.querySelector('#picker-path').value.toLowerCase() === p.toLowerCase()",
                arg=str(FOLDER))
            page.fill("#picker-new", "created-in-test")
            page.click("#picker-create")
            page.wait_for_function(
                "document.querySelector('#picker-path').value.toLowerCase().endsWith('created-in-test')")
            check("create folder: picker navigates into it", True)
            check("folder created on disk", (FOLDER / "created-in-test").is_dir())

            # duplicate name in the same parent -> error
            page.click("#picker-up")
            page.wait_for_function(
                "p => document.querySelector('#picker-path').value.toLowerCase() === p.toLowerCase()",
                arg=str(FOLDER))
            page.fill("#picker-new", "created-in-test")
            page.click("#picker-create")
            try:
                page.locator("#picker-error").wait_for(state="visible", timeout=3000)
                dup_ok = True
            except Exception:
                dup_ok = False
            check("duplicate folder name shows an error", dup_ok)

            # navigate back into the created folder and open it
            page.locator(".prow", has_text="created-in-test").first.click()
            page.wait_for_function(
                "document.querySelector('#picker-path').value.toLowerCase().endsWith('created-in-test')")
            page.click("#picker-open")
            time.sleep(0.8)
            check("created folder opens as a project tab",
                  page.locator(".tab.active .name").inner_text() == "created-in-test",
                  page.locator(".tab.active .name").inner_text())
            check("empty new project shows 4 columns",
                  page.locator("#board .col").count() == 4,
                  page.locator("#board .col").count())
            check("missing TODO.md notice shown",
                  page.locator("#notice").is_visible()
                  and "TODO.md not found" in page.locator("#notice").inner_text())
            check("SSE dot visible with project open", page.locator("#conn").is_visible())

            # favicon: linked in the head and served as image/svg+xml
            check("favicon link tag present",
                  page.locator('link[rel="icon"][href="/favicon.svg"]').count() == 1)
            r = page.request.get("http://localhost:%d/favicon.svg" % PORT)
            check("favicon.svg served with svg content type",
                  r.status == 200 and "image/svg+xml" in (r.headers.get("content-type") or ""),
                  (r.status, r.headers.get("content-type")))

            # 36. resource limits: no watcher on a drive root, folder state
            #     released after the last client leaves, SSE connection cap.
            #     The open tab holds one stream (created-in-test).
            root = str(pathlib.Path(str(FOLDER)).anchor)
            root_resp = sse_open(PORT, root)
            st = api_state(PORT)
            root_entry = next((f for f in st["folders"]
                               if f["folder"].lower() == root.lower()), None)
            mine = next(
                (f for f in st["folders"]
                 if f["folder"].lower() == str(FOLDER / "created-in-test").lower()),
                None)
            check("drive root gets no file watcher",
                  root_entry is not None and root_entry["watcher"] is False
                  and mine is not None and mine["watcher"] is True,
                  (root_entry, mine))
            root_resp.close()

            watched = FOLDER / "watchtarget"
            watched.mkdir(exist_ok=True)
            (watched / "TODO.md").write_text(
                "# Tasks\n\n## Backlog\n- Watched task\n",
                encoding="utf-8", newline="\n")
            wt_resp = sse_open(PORT, watched)
            st = api_state(PORT)
            wt_entry = next((f for f in st["folders"]
                             if f["folder"].lower() == str(watched).lower()), None)
            check("attached client gets a folder watcher",
                  wt_entry is not None and wt_entry["watcher"] is True
                  and wt_entry["clients"] == 1,
                  wt_entry)
            wt_resp.close()
            released = False
            end = time.time() + 4.0
            while time.time() < end:
                st = api_state(PORT)
                if not any(f["folder"].lower() == str(watched).lower()
                           for f in st["folders"]):
                    released = True
                    break
                time.sleep(0.1)
            check("folder state released after the last client leaves",
                  released)

            # fill streams up to the cap (MAX_SSE_CLIENTS=5), then refuse
            raw = []
            for _ in range(10):
                if api_state(PORT)["sse"] >= 5:
                    break
                raw.append(sse_open(PORT, watched))
            st = api_state(PORT)
            try:
                extra = sse_open(PORT, watched)
                extra.close()
                refused = False
            except urllib.error.HTTPError as e:
                refused = e.code == 503
            check("SSE connection cap refuses the extra client",
                  st["sse"] == 5 and refused, st["sse"])
            errs = api_state(PORT).get("errors", [])
            check("SSE cap refusal recorded on /api/state",
                  any(e["kind"] == "http" and e["detail"].startswith("503")
                      for e in errs), errs[-3:])
            for r in raw:
                r.close()

            # a read error at connect time must fail the request instead of
            # leaking a cap slot and a folder watcher: cleanup used to be
            # registered only after the initial board read
            broken = FOLDER / "brokentarget"
            broken.mkdir(exist_ok=True)
            (broken / "TODO.md").mkdir(exist_ok=True)  # a directory: EISDIR
            end = time.time() + 4.0
            while time.time() < end and api_state(PORT)["sse"] != 1:
                time.sleep(0.1)  # let the closed streams above finish
            for _ in range(3):
                try:
                    sse_open(PORT, broken).close()
                except Exception:
                    pass  # the failed connect is the expected outcome
            st = api_state(PORT)
            leak = next((f for f in st["folders"]
                         if f["folder"].lower() == str(broken).lower()), None)
            check("SSE read error leaks no slot and no watcher",
                  st["sse"] == 1 and leak is None, (st["sse"], leak))
            shutil.rmtree(broken, ignore_errors=True)

            # 37. the open project's folder disappears: reloading the page
            #     fails to load it and the board must not keep the previous
            #     project's cards on screen
            shutil.rmtree(FOLDER / "created-in-test", ignore_errors=True)
            page.reload()
            try:
                page.locator("#board .empty").wait_for(state="visible", timeout=4000)
                empty_ok = True
            except Exception:
                empty_ok = False
            check("failed project load shows an empty board",
                  empty_ok and page.locator("#board .task").count() == 0,
                  page.locator("#board").inner_text()[:120])
            check("failed project load shows an error notice",
                  page.locator("#notice").is_visible()
                  and "folder not found" in page.locator("#notice").inner_text(),
                  page.locator("#notice").inner_text())

            # 37 (cont.) the failure is its own state: folder, reason and a
            #      Retry button — not the generic "No project open" — and the
            #      error notice must not fade out by itself
            check("failed load shows its own state with a Retry button",
                  page.locator("#retry-load").is_visible()
                  and "created-in-test" in page.locator("#board .empty").inner_text(),
                  page.locator("#board").inner_text()[:120])
            time.sleep(4.5)  # every error notice used to hide after 4s
            check("failed-load notice does not fade by itself",
                  page.locator("#notice").is_visible()
                  and "folder not found" in page.locator("#notice").inner_text(),
                  page.locator("#notice").inner_text())

            # 37 (cont.) Retry re-issues the load request for the same
            #      folder: bring the folder back and the board loads without
            #      a page reload
            (FOLDER / "created-in-test").mkdir(exist_ok=True)
            (FOLDER / "created-in-test" / "TODO.md").write_text(
                "# Tasks\n\n## Backlog\n- Back after retry\n",
                encoding="utf-8", newline="\n")
            try:
                page.click("#retry-load", timeout=2000)
                clicked = True
            except Exception:
                clicked = False
            loaded = False
            end = time.time() + 5.0
            while time.time() < end:
                if page.locator(
                        "#board .task", has_text="Back after retry").count() == 1:
                    loaded = True
                    break
                time.sleep(0.2)
            check("Retry re-issues the load request",
                  clicked and loaded
                  and page.locator("#retry-load").count() == 0
                  and page.locator("#notice").is_hidden(),
                  (clicked, loaded, page.locator("#board").inner_text()[:80]))

            browser.close()
    finally:
        if srv.poll() is None:
            srv.terminate()

    failed = [r for r in results if not r[1]]
    print("\n%d/%d passed" % (len(results) - len(failed), len(results)))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
