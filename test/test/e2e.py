# E2E test for the task board: click cycles priority, drag between columns,
# reorder within a column, add task, clear-all on Done, SSE push, tabs,
# project picker, project creation.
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

PROJECT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from server_binary import build_binary

GO_BINARY = build_binary()
PORT = 3011
BASE_URL = "http://localhost:%d/" % PORT
# skill script ships in the repo (override with env SKILL_BOARD_PY to test
# the installed copy)
BOARD_PY = os.environ.get("SKILL_BOARD_PY") or str(
    pathlib.Path(__file__).resolve().parents[2] /
    "skill" / "task-board" / "scripts" / "board.py")

CANON = """# Tasks

## Backlog
- Alpha @high
- Beta @low

## In Progress
- Gamma @medium

## Done
- Delta

## Stash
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

# Drag a project tab onto the start/end edge of another one: the strip
# reorders in localStorage, no request is sent. The edge follows the
# strip axis: left/right halves on top, top/bottom edges in the left rail.
TAB_DRAG_JS = """([fromName, toName, side]) => {
  const strip = document.getElementById('tab-list');
  const tabs = [...strip.querySelectorAll('.tab')];
  const src = tabs.find((t) => t.textContent.includes(fromName));
  const dst = tabs.find((t) => t.textContent.includes(toName));
  if (!src) return 'source tab not found: ' + fromName;
  if (!dst) return 'target tab not found: ' + toName;
  const dt = new DataTransfer();
  const r = dst.getBoundingClientRect();
  const vertical = document.body.classList.contains('tabs-left');
  const x = vertical ? r.left + r.width / 2
                     : (side === 'before' ? r.left + 4 : r.right - 4);
  const y = vertical ? (side === 'before' ? r.top + 4 : r.bottom - 4)
                     : r.top + r.height / 2;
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


def drag_tabs_resize(page, delta):
    box = page.locator("#tabs-resize").bounding_box()
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + 100
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx + delta, cy)
    page.mouse.up()


def wait_body_padding_left(page, expected, timeout=3.0):
    end = time.time() + timeout
    while time.time() < end:
        if page.evaluate("() => getComputedStyle(document.body).paddingLeft") == expected:
            return True
        time.sleep(0.05)
    return False


def wait_hidden(page, selector, timeout=2.0):
    """Poll until the element exists and its computed visibility is hidden.

    The left rail fades out over 300 ms: visibility flips after the padding
    animation, so a plain is_hidden() right after padding hits 0px races it.
    """
    end = time.time() + timeout
    while time.time() < end:
        if page.evaluate(
                "(s) => { const el = document.querySelector(s);"
                " return !!el && getComputedStyle(el).visibility === 'hidden'; }",
                selector):
            return True
        time.sleep(0.05)
    return False


def read_todo(project_dir):
    """Read the board file; retry while an atomic rename swap locks it."""
    for _ in range(100):
        try:
            return (project_dir / "TODO.md").read_text(encoding="utf-8")
        except PermissionError:
            time.sleep(0.02)
    raise AssertionError("TODO.md stayed locked for reading")


def write_todo(project_dir, text):
    """Write the board file; retry while an atomic rename swap locks it."""
    for _ in range(100):
        try:
            (project_dir / "TODO.md").write_text(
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
        return 0


def wait_file(project_dir, marker, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if marker in read_todo(project_dir):
            return True
        time.sleep(0.1)
    return False


def section_text(project_dir, name):
    txt = read_todo(project_dir)
    if "## " + name + "\n" not in txt:
        return ""
    return txt.split("## " + name + "\n")[1].split("## ")[0]


def wait_section(project_dir, name, marker, timeout=4.0):
    """Poll until `marker` shows up inside the named section."""
    end = time.time() + timeout
    while time.time() < end:
        if marker in section_text(project_dir, name):
            return True
        time.sleep(0.1)
    return False


def section_line(project_dir, section, needle):
    for line in section_text(project_dir, section).splitlines():
        if needle in line:
            return line.strip()
    return ""


def wait_line(project_dir, section, needle, expected, timeout=4.0):
    """Poll until the section's line containing `needle` starts with `expected`.
    Servers may append service metadata (e.g. @created) to the task line."""
    end = time.time() + timeout
    while time.time() < end:
        if section_line(project_dir, section, needle).startswith(expected):
            return True
        time.sleep(0.1)
    return False


def wait_order(project_dir, section, first, second, timeout=4.0):
    """Poll until `first` appears before `second` inside the named section."""
    end = time.time() + timeout
    while time.time() < end:
        txt = section_text(project_dir, section)
        if first in txt and second in txt and txt.index(first) < txt.index(second):
            return True
        time.sleep(0.1)
    return False


def wait_removed(project_dir, text, timeout=4.0):
    """Poll until `text` disappears from the TODO file."""
    end = time.time() + timeout
    while time.time() < end:
        if text not in read_todo(project_dir):
            return True
        time.sleep(0.1)
    return False


def click_expect(page, locator, project_dir, section, needle, expected,
                 quick_timeout=0.6, full_timeout=4.0, retries=4, exact=False):
    """Click `locator` and wait for the TODO line starting with `expected`.

    A card click can be swallowed by the frontend's mutation blocker
    (request in flight or the 250 ms cooldown). Retry the click until the
    file reflects the change, so a slow server does not flip the test.
    When `exact` is set, the line must equal `expected` exactly — needed for
    the "back to none" priority step, where "- Alpha @high" would otherwise
    satisfy startswith("- Alpha") too early.
    """
    def line_matches():
        line = section_line(project_dir, section, needle)
        return line == expected if exact else line.startswith(expected)
    for _ in range(retries):
        locator.click()
        end = time.time() + quick_timeout
        while time.time() < end:
            if line_matches():
                return True
            time.sleep(0.05)
    locator.click()
    end = time.time() + full_timeout
    while time.time() < end:
        if line_matches():
            return True
        time.sleep(0.05)
    return False


def sort_expect(page, project_dir, section, first, second,
                quick_timeout=0.6, full_timeout=4.0, retries=4):
    """Click the section sort button and wait until `first` precedes `second`.

    The sort click can race the previous card mutation: the TODO file
    already reflects that mutation, but the frontend has not processed
    its response yet, so the sort posts a stale rev and the server
    refuses it with 409. Sorting is idempotent, so retry the click
    until the file order changes instead of failing on the first
    refused click.
    """
    button = page.locator('.sort-btn[data-section="%s"]' % section)
    for _ in range(retries):
        button.click()
        if wait_order(project_dir, section, first, second,
                      timeout=quick_timeout):
            return True
    button.click()
    return wait_order(project_dir, section, first, second,
                      timeout=full_timeout)


def api_state(port):
    """GET /api/state — live watchers and SSE connections of the server."""
    with urllib.request.urlopen(
            "http://localhost:%d/api/state" % port, timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))


def sse_open(port, project):
    """Open a raw SSE stream and wait for its first board event."""
    req = urllib.request.Request(
        "http://localhost:%d/events?project=%s"
        % (port, urllib.parse.quote(project)))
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


def create_test_project(base_dir, name, content=None):
    """Create a test project directory with TODO.md."""
    project_dir = base_dir / name
    project_dir.mkdir(parents=True, exist_ok=True)
    if content is None:
        content = CANON
    (project_dir / "TODO.md").write_text(content, encoding="utf-8", newline="\n")
    return project_dir


def main():
    # Use a unique base directory under ~/agent-task-board for this test run
    base_dir = pathlib.Path.home() / "agent-task-board"
    base_dir.mkdir(parents=True, exist_ok=True)
    
    test_suffix = str(int(time.time() * 1000))[-6:]
    project1_name = "e2e-main-" + test_suffix
    project2_name = "e2e-sub-" + test_suffix
    
    project1_dir = create_test_project(base_dir, project1_name)
    project2_dir = create_test_project(base_dir, project2_name, 
        "# Tasks\n\n## Backlog\n- Sub task @medium\n\n"
        "## done\n- Finished earlier @low\n\n"
        "## Backlog\n- Also in backlog @high\n")

    # clean leftovers of previous runs
    for leftover in ["created-in-test", "watchtarget", "brokentarget"]:
        p = base_dir / leftover
        if p.exists():
            shutil.rmtree(p, ignore_errors=True)

    env = dict(os.environ, PORT=str(PORT), MAX_SSE_CLIENTS="5")
    srv = subprocess.Popen([str(GO_BINARY), "serve"], cwd=PROJECT, env=env,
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
            page.goto(BASE_URL + "?project=" + urllib.parse.quote(project1_name))
            page.wait_for_selector(".task")

            # 1. click cycles the priority tag smallest -> largest and wraps;
            #    no auto-sort any more
            #    (Alpha @high -> none -> @low -> @mid -> @high -> none)
            #    pause after each update: the board swallows card clicks for
            #    250 ms after a mutation (double-click protection)
            alpha = page.locator(".task", has_text="Alpha").first
            check("click cycles @high -> none",
                  click_expect(page, alpha, project1_dir, "Backlog", "Alpha", "- Alpha"),
                  section_line(project1_dir, "Backlog", "Alpha"))
            check("click cycles none -> @low",
                  click_expect(page, alpha, project1_dir, "Backlog", "Alpha", "- Alpha @low"),
                  section_line(project1_dir, "Backlog", "Alpha"))
            check("click cycles @low -> @mid",
                  click_expect(page, alpha, project1_dir, "Backlog", "Alpha", "- Alpha @mid"),
                  section_line(project1_dir, "Backlog", "Alpha"))
            check("click cycles @mid -> @high",
                  click_expect(page, alpha, project1_dir, "Backlog", "Alpha", "- Alpha @high"),
                  section_line(project1_dir, "Backlog", "Alpha"))
            cycled_back = click_expect(page, alpha, project1_dir, "Backlog", "Alpha", "- Alpha", exact=True)
            txt = read_todo(project1_dir)
            bl = section_text(project1_dir, "Backlog")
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

            # 2. manual sort button sits right of + and re-orders the column;
            #    the counter sits next to the section name now
            head = page.evaluate(
                """() => [...document.querySelectorAll(
                    '.col[data-section="Backlog"] .h2-right > *')]
                    .map((e) => e.className)""")
            check("sort button sits right of +",
                  head == ["add-btn", "sort-btn"], head)
            check("counter sits next to the section name",
                  page.locator('.col[data-section="Backlog"] .h2-left .count').count() == 1)
            check("sort button re-orders the column by priority",
                  sort_expect(page, project1_dir, "Backlog", "Beta", "Alpha"),
                  section_text(project1_dir, "Backlog"))

            # 3. dropping a card back on its own spot is a no-op: without a
            #     re-render the card must not stay dimmed as if still dragged
            res = page.evaluate(DRAG_SAME_JS, "Beta")
            check("same-spot drop leaves the card undimmed", res == "ok", res)

            # 4. clear button on Done sits between + and ⇅; nowhere else
            head = page.evaluate(
                """() => [...document.querySelectorAll(
                    '.col[data-section="Done"] .h2-right > *')]
                    .map((e) => e.className)""")
            check("clear button sits between ⇅ on Done (no + button)",
                  head == ["clear-btn", "sort-btn"], head)
            check("Done counter sits next to the section name",
                  page.locator('.col[data-section="Done"] .h2-left .count').count() == 1)
            check("clear button only on Done",
                  page.locator('.col[data-section="Backlog"] .clear-btn').count() == 0)
            check("+ button only on Backlog",
                  page.locator('.col[data-section="In Progress"] .add-btn').count() == 0 and
                  page.locator('.col[data-section="Done"] .add-btn').count() == 0)

            # 5. the confirm modal cancels the clear; accepting empties Done,
            #     the section header must stay for later moves into Done
            page.locator('.clear-btn[data-section="Done"]').click()
            page.wait_for_selector("#confirm-modal", state="visible")
            check("dismissed confirm keeps completed tasks",
                  "Delta" in section_text(project1_dir, "Done"), section_text(project1_dir, "Done"))
            page.click("#confirm-cancel")
            page.wait_for_selector("#confirm-modal", state="hidden")
            page.locator('.clear-btn[data-section="Done"]').click()
            page.wait_for_selector("#confirm-modal", state="visible")
            page.click("#confirm-ok")
            end = time.time() + 4
            while time.time() < end and section_text(project1_dir, "Done").strip():
                time.sleep(0.1)
            txt = read_todo(project1_dir)
            check("clear removes every completed task, section stays",
                  "## Done" in txt and section_text(project1_dir, "Done").strip() == "",
                  section_text(project1_dir, "Done"))
            done_cards = page.locator('.list[data-section="Done"] .task')
            end = time.time() + 4
            while time.time() < end and done_cards.count():
                time.sleep(0.1)
            check("Done column empty on the board", done_cards.count() == 0,
                  done_cards.count())

            # 6. drag Backlog/Alpha to the top of In Progress
            res = page.evaluate(DRAG_JS, ["Alpha", "In Progress", 0.0])
            check("drag across columns",
                  res == "ok" and wait_section(project1_dir, "In Progress", "- Alpha"), res)
            check("dropped task is first in target column",
                  wait_order(project1_dir, "In Progress", "Alpha", "Gamma"),
                  section_text(project1_dir, "In Progress"))

            # 7. reorder within In Progress: move Alpha (now first) to the end
            res = page.evaluate(DRAG_JS, ["Alpha", "In Progress", 0.99])
            check("reorder within column",
                  res == "ok" and wait_order(project1_dir, "In Progress", "Gamma", "Alpha"),
                  section_text(project1_dir, "In Progress"))

            # 8. drag to Done: state follows the column, line stays plain
            res = page.evaluate(DRAG_JS, ["Gamma", "Done", 0.0])
            check("drop into Done moves task into Done section",
                  res == "ok" and wait_section(project1_dir, "Done", "- Gamma")
                  and "[x]" not in read_todo(project1_dir),
                  res)
            done_gamma = page.locator('.list[data-section="Done"] .task',
                                      has_text="Gamma")
            end = time.time() + 4
            while time.time() < end and not done_gamma.count():
                time.sleep(0.1)

            # 9. drag out of Stash into Backlog, then into Stash
            res = page.evaluate(DRAG_JS, ["Epsilon", "Backlog", 0.0])
            check("drag out of Stash",
                  res == "ok" and wait_section(project1_dir, "Backlog", "- Epsilon"),
                  res)
            res = page.evaluate(DRAG_JS, ["Beta", "Stash", 0.0])
            check("drop into Stash",
                  res == "ok" and wait_section(project1_dir, "Stash", "- Beta"), res)

            # 10. add task: the modal is hidden, "+" next to the counter opens it
            add_btn = page.locator('.add-btn[data-section="Backlog"]')
            form = page.locator('#task-text')
            check("add-task modal hidden until + is clicked",
                  page.locator('#task-modal').is_hidden())
            add_btn.click()
            check("+ button opens the add-task modal",
                  page.locator('#task-modal').is_visible() and form.is_visible())
            check("add input has no length cap",
                  form.get_attribute("maxlength") is None,
                  form.get_attribute("maxlength"))
            check("add field is a multiline textarea",
                  form.evaluate("el => el.tagName") == "TEXTAREA"
                  and int(form.get_attribute("rows") or 0) >= 2,
                  form.evaluate("el => el.tagName"))
            form.fill("Fresh task from UI")
            form.press("Enter")
            check("add task writes to file", wait_file(project1_dir, "- Fresh task from UI"))
            check("Enter closes the add-task modal",
                  page.locator('#task-modal').is_hidden())
            time.sleep(0.3)
            check("added task visible on board",
                  page.locator(".task", has_text="Fresh task from UI").count() == 1)

            # 10a. Cancel closes the modal and drops the typed text:
            # nothing reaches TODO.md and the board stays unchanged
            add_btn.click()
            form.fill("Cancelled task text")
            page.click("#task-cancel")
            time.sleep(0.3)
            check("Cancel closes the add-task modal",
                  page.locator('#task-modal').is_hidden())
            check("Cancel writes nothing to file",
                  "Cancelled task text" not in read_todo(project1_dir))
            check("Cancel adds nothing to the board",
                  page.locator(".task", has_text="Cancelled task text").count() == 0)

            # 10a2. a click on the backdrop keeps the modal open: a misclick
            # outside the dialog must not drop the typed text
            add_btn.click()
            form.fill("Keep typing")
            page.mouse.click(3, 3)
            time.sleep(0.2)
            check("backdrop click keeps the add-task modal open",
                  page.locator('#task-modal').is_visible()
                  and form.input_value() == "Keep typing")
            page.click("#task-cancel")
            time.sleep(0.2)
            check("Cancel still closes after a backdrop click",
                  page.locator('#task-modal').is_hidden())

            # 10b. multiline field: a typed line break (Shift+Enter) collapses
            # to a space on submit (a card is one TODO.md line; server rejects \n)
            add_btn.click()
            form.click()
            form.press_sequentially("First line")
            form.press("Shift+Enter")
            form.press_sequentially("Second line")
            page.click("#task-add")
            check("multiline add collapses the line break",
                  wait_file(project1_dir, "- First line Second line"))

            # 10c. tag chips: one click writes a priority tag or @loop; the
            # text stays the source of truth, so typed tags light their chip
            add_btn.click()
            check("add-task modal shows tag chips",
                  page.locator("#task-chips .chip").count() == 4
                  and page.locator("#task-chips").is_visible())
            check("chips carry tag labels",
                  page.locator("#task-chips .chip").all_inner_texts()
                  == ["@high", "@mid", "@low", "@loop"],
                  page.locator("#task-chips .chip").all_inner_texts())
            check("chip hint explains the tags",
                  page.locator("#task-modal .tag-hint").inner_text()
                  == "Priority ranks the card in its column. @loop keeps it for reuse.")
            check("chips have no border",
                  page.locator('.chip[data-prio="high"]')
                  .evaluate("el => getComputedStyle(el).borderTopWidth") == "0px")
            form.fill("Chip task")
            page.locator('.chip[data-prio="high"]').click()
            check("High chip appends @high",
                  form.input_value() == "Chip task @high", form.input_value())
            check("active chip is pressed",
                  page.locator('.chip[data-prio="high"]').get_attribute("aria-pressed") == "true")
            check("active @high chip takes the high colour",
                  page.locator('.chip[data-prio="high"]')
                  .evaluate("el => getComputedStyle(el).color") == "rgb(255, 107, 107)",
                  page.locator('.chip[data-prio="high"]')
                  .evaluate("el => getComputedStyle(el).color"))
            page.locator('.chip[data-prio="mid"]').click()
            check("priority chips are exclusive",
                  form.input_value() == "Chip task @mid", form.input_value())
            page.locator('.chip[data-prio="mid"]').click()
            check("second click removes the priority tag",
                  form.input_value() == "Chip task", form.input_value())
            page.locator('.chip[data-loop]').click()
            check("Repeat chip appends @loop",
                  form.input_value() == "Chip task @loop", form.input_value())
            check("active @loop chip takes the accent colour",
                  page.locator('.chip[data-loop]')
                  .evaluate("el => getComputedStyle(el).color") == "rgb(79, 140, 255)",
                  page.locator('.chip[data-loop]')
                  .evaluate("el => getComputedStyle(el).color"))
            page.locator('.chip[data-loop]').click()
            check("second click removes @loop",
                  form.input_value() == "Chip task", form.input_value())
            form.fill("Typed @low")
            check("typed tag lights its chip",
                  page.locator('.chip[data-prio="low"]').get_attribute("aria-pressed") == "true")
            form.fill("@high @low keep spacing")
            page.locator('.chip[data-prio="low"]').click()
            check("priority chip keeps one tag",
                  form.input_value() == "keep spacing @low", form.input_value())
            form.fill("Typed @low")
            page.locator('.chip[data-prio="high"]').click()
            page.locator('.chip[data-loop]').click()
            page.click("#task-add")
            check("chips add their tags to the file",
                  wait_file(project1_dir, "- Typed @high @loop"))
            add_btn.click()
            check("chips reset when the modal opens",
                  page.locator('#task-chips .chip[aria-pressed="true"]').count() == 0)
            page.click("#task-cancel")

            # 11. delete button removes the task from file and board;
            # the card is created through the modal's Add button here
            add_btn.click()
            form.fill("Doomed to die")
            page.click("#task-add")
            check("pre-delete: task added", wait_file(project1_dir, "- Doomed to die"))
            time.sleep(0.3)
            doomed = page.locator(".task", has_text="Doomed to die")
            doomed.wait_for(timeout=4000)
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
                  not in read_todo(project1_dir))

            # 12. a double-click on x must delete exactly one task, not two;
            #      the bystander sits after the victim so a stale second
            #      delete would silently remove it too
            add_btn.click()
            form.fill("Double click victim")
            form.press("Enter")
            check("pre-dblclick: task added", wait_file(project1_dir, "- Double click victim"))
            add_btn.click()
            form.fill("Double click bystander")
            form.press("Enter")
            check("pre-dblclick: bystander added",
                  wait_file(project1_dir, "- Double click bystander"))
            time.sleep(0.3)
            victim = page.locator(".task", has_text="Double click victim")
            victim.hover()
            box = victim.locator(".del").bounding_box()
            cnt_before = page.locator('.list[data-section="Backlog"] .task').count()
            page.mouse.dblclick(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            # wait for exactly one deletion: victim gone, bystander stays
            victim_gone = wait_removed(project1_dir, "Double click victim")
            cnt_after = page.locator('.list[data-section="Backlog"] .task').count()
            txt = read_todo(project1_dir)
            check("double-click deletes exactly one task",
                  victim_gone and cnt_after == cnt_before - 1
                  and "Double click victim" not in txt
                  and "Double click bystander" in txt,
                  "%d -> %d" % (cnt_before, cnt_after))

            # 13. a mutation carrying a stale rev must be refused with 409
            #      plus the current board, leaving the file untouched —
            #      server side is in /api/board
            # the same staleness through the UI: type into the add-task modal, let
            # the file change outside (the SSE update queues behind the open
            # modal), submit — the client auto-retries once on 409 for 'add',
            # adopts the fresh board and saves the typed text
            add_btn.click()
            form.fill("Typed before the external change")
            write_todo(project1_dir, read_todo(project1_dir).replace(
                "## Backlog\n", "## Backlog\n- External before 409\n", 1))
            time.sleep(1.0)  # the SSE update arrives and is queued
            form.press("Enter")
            time.sleep(1.0)  # auto-retry happens here
            check("UI 409 auto-retries add and saves typed text",
                  wait_file(project1_dir, "- Typed before the external change")
                  and page.locator(
                      ".task", has_text="External before 409").count() == 1)

            # 14-16. request guards, Host rule, project wording and newline
            #        section names are tested by the Go test suite.

            # 17. edit modal: the pencil opens the same shell as Add task,
            #     Escape cancels, Save writes the new text
            fresh = page.locator(".task", has_text="Fresh task from UI")
            fresh.hover()
            fresh.locator(".edit-btn").click()
            page.locator("#task-modal").wait_for(state="visible", timeout=3000)
            check("pencil opens the edit modal",
                  page.locator("#task-modal-title").text_content() == "Edit task"
                  and page.locator("#task-add").inner_text() == "Save",
                  (page.locator("#task-modal-title").text_content(),
                   page.locator("#task-add").inner_text()))
            edit_input = page.locator("#task-text")
            check("edit modal is prefilled with the card text",
                  edit_input.input_value() == "Fresh task from UI",
                  edit_input.input_value())
            check("edit field has no length cap",
                  edit_input.evaluate("el => el.maxLength") == -1,
                  edit_input.evaluate("el => el.maxLength"))
            edit_input.press("Escape")
            check("Escape cancels edit",
                  page.locator("#task-modal").is_hidden()
                  and page.locator(".task", has_text="Fresh task from UI").count() == 1)
            fresh = page.locator(".task", has_text="Fresh task from UI")
            fresh.hover()
            fresh.locator(".edit-btn").click()
            page.locator("#task-modal").wait_for(state="visible")
            page.locator("#task-text").fill("Fresh task from UI v2")
            page.locator("#task-add").click()
            check("Save writes the edit to file", wait_file(project1_dir, "Fresh task from UI v2"))
            try:
                page.locator(".task", has_text="Fresh task from UI v2").wait_for(timeout=4000)
                edited_ui = True
            except Exception:
                edited_ui = False
            check("edited task visible on board", edited_ui)

            # 18. no length cap: a card well past 600 chars saves in full,
            #     and the edit field grows to fit it (wraps, no single line)
            long_text = ("очень длинная задача для проверки переноса " * 16).strip()
            add_btn.click()
            form.fill(long_text)
            form.press("Enter")
            check("long task added", wait_file(project1_dir, long_text[:30]))
            check("long task saved in full, past 600 chars",
                  long_text in read_todo(project1_dir))
            time.sleep(0.3)
            long_card = page.locator(".task", has_text=long_text[:30])
            long_card.hover()
            long_card.locator(".edit-btn").click()
            page.locator("#task-modal").wait_for(state="visible")
            long_ta = page.locator("#task-text")
            box = long_ta.bounding_box()
            check("edit field grows to fit long text",
                  box and box["height"] > 40, box and box["height"])
            long_ta.press("Escape")

            # 19. SSE: file change made externally appears without reload
            txt = read_todo(project1_dir)
            write_todo(project1_dir, txt.replace(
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
            whole = (project1_dir / "TODO.md").read_bytes()
            changed = whole.replace(
                b"## Backlog\n", b"## Backlog\n- Changed under lock @low\n", 1)
            with open(project1_dir / "TODO.md", "r+b") as lf:
                lf.seek(0)
                try:
                    msvcrt.locking(lf.fileno(), msvcrt.LK_NBLCK, 1)
                    locked = True
                except OSError as e:
                    check("locked file read keeps the board on screen", False, e)
                if locked:
                    # byte 0 stays locked, bytes 1.. are free to rewrite:
                    # the closed second handle fires the folder watcher
                    with open(project1_dir / "TODO.md", "r+b") as w:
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
            txt = read_todo(project1_dir)
            write_todo(project1_dir, txt.replace(
                "## Backlog\n", "## Backlog\n- Lock recovered @low\n", 1))
            try:
                page.locator(".task", has_text="Lock recovered").wait_for(timeout=4000)
                check("board updates after the lock drops", True)
            except Exception as e:
                check("board updates after the lock drops", False, e)

            # 20. an external update must not wipe an open edit modal
            edit_card = page.locator(".task", has_text="Fresh task from UI").first
            edit_card.hover()
            edit_card.locator(".edit-btn").click()
            page.locator("#task-modal").wait_for(state="visible", timeout=3000)
            ta = page.locator("#task-text")
            ta.fill("набранный текст не должен исчезнуть")
            txt = read_todo(project1_dir)
            write_todo(project1_dir, txt.replace(
                "## Backlog\n", "## Backlog\n- during edit @low\n", 1))
            time.sleep(1.0)
            still_there = (page.locator("#task-modal").is_visible()
                           and ta.input_value()
                           == "набранный текст не должен исчезнуть")
            check("external update keeps the open edit modal intact", still_there)
            ta.press("Escape")
            time.sleep(0.5)
            check("queued update applies after the modal closes",
                  page.locator(".task", has_text="during edit").count() == 1)

            # 21. search field present; the match count sits inside the
            #     field and tracks the highlighted cards
            check("search field present", page.locator("#search").is_visible())
            page.fill("#search", "a")
            hits = page.locator(".task.search-hit").count()
            count_text = page.locator("#search-count").inner_text()
            check("search count shows the number of matching cards",
                  page.locator("#search-count").is_visible()
                  and count_text == str(hits),
                  (count_text, hits))
            page.fill("#search", "zzz-no-such-task")
            check("search count shows zero when nothing matches",
                  page.locator("#search-count").inner_text() == "0")
            page.fill("#search", "")
            check("search count hides when the field is cleared",
                  page.locator("#search-count").is_hidden())

            # ---------- tabs & projects modal ----------

            # 22. "+" opens the projects modal, it lists projects with checkboxes
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.wait_for_selector("#projects-list .proj-row")
            check("projects modal opens with project rows",
                  page.locator("#projects-list .proj-row").count() >= 2)

            # 23. global project is always in list
            check("global project in list",
                  page.locator("#projects-list .proj-name.global").count() == 1)

            # 24. create a new project from a modal with the same design as
            #     the projects window: name field, Create/Cancel actions
            created_name = "e2e-new-" + test_suffix
            page.click("#projects-create")
            page.wait_for_selector("#create-modal", state="visible")
            check("create project opens its own modal",
                  page.locator("#create-name").is_visible()
                  and page.locator("#create-ok").is_visible()
                  and page.locator("#create-cancel").is_visible())
            page.fill("#create-name", created_name)
            page.click("#create-ok")
            page.wait_for_selector("#create-modal", state="hidden")
            page.wait_for_selector('input[data-project="%s"]' % created_name)
            check("create project adds it to the list",
                  page.locator('input[data-project="%s"]' % created_name).count() == 1)
            check("create project writes TODO.md",
                  (base_dir / created_name / "TODO.md").is_file())
            # an invalid name shows the inline error, the modal stays open
            page.click("#projects-create")
            page.wait_for_selector("#create-modal", state="visible")
            page.fill("#create-name", "bad name")
            page.click("#create-ok")
            page.wait_for_selector("#create-error:not([hidden])")
            check("create project shows an inline error",
                  page.locator("#create-modal").is_visible()
                  and "invalid" in page.locator("#create-error").inner_text())
            page.keyboard.press("Escape")
            page.wait_for_selector("#create-modal", state="hidden")

            # delete the created project through the row action and confirm
            row = page.locator(".proj-row", has=page.locator(
                'input[data-project="%s"]' % created_name))
            row.hover()
            row.locator(".delete-project").click()
            page.wait_for_selector("#confirm-modal", state="visible")
            page.click("#confirm-ok")
            page.wait_for_selector('input[data-project="%s"]' % created_name,
                                   state="detached")
            check("delete project removes its row",
                  page.locator('input[data-project="%s"]' % created_name).count() == 0)
            check("delete project removes its folder",
                  not (base_dir / created_name).exists())

            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")

            # 25. open project2 by checking its checkbox
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            # Find the checkbox for project2 and check it
            checkbox = page.locator('input[data-project="%s"]' % project2_name)
            if checkbox.count() > 0:
                checkbox.check()
                # the modal stays open after a checkbox click: pick several
                # projects in a row without reopening the window
                check("checkbox keeps projects modal open",
                      page.locator("#projects-modal").is_visible())
                page.locator(".tab.active .name", has_text=project2_name).wait_for(
                    timeout=5000)
                check("checkbox opens project as tab",
                      page.locator("#tab-list .tab").count() == 2
                      and page.locator(".tab.active .name").inner_text() == project2_name)
                # the clicked row keeps focus on its checkbox; the delete icon
                # must still hide when the mouse pointer leaves that row
                page.mouse.move(5, 5)
                delete_icon = page.locator(
                    '.proj-row input[data-project="%s"] ~ .delete-project' % project2_name)
                check("delete icon hides after pointer leaves the row",
                      delete_icon.evaluate("el => getComputedStyle(el).opacity") == "0",
                      delete_icon.evaluate("el => getComputedStyle(el).opacity"))
                page.click("#projects-close")
                page.wait_for_selector("#projects-modal", state="hidden")
            else:
                check("project2 found in list", False, "project2 not in modal list")

            # 26. this project has only Backlog + lowercase "done": the board
            #      draws those two and no phantom canonical columns, and
            #      clear button treats "done" as the Done column
            check("project renders only its own sections",
                  page.locator("#board .col").count() == 2,
                  page.locator("#board .col").count())
            check("clear button on the lowercase done column",
                  page.locator('.col[data-section="done"] .clear-btn').count() == 1
                  and page.locator('.col[data-section="Done"]').count() == 0)
            r = post_raw(json.dumps({"project": project2_name,
                                     "action": "add", "section": "Done",
                                     "text": "Lands in lowercase section"}))
            sub_txt = read_todo(project2_dir)
            check("API resolves Done to the lowercase done section",
                  r == 200 and "## Done" not in sub_txt
                  and "Lands in lowercase section" in sub_txt.split("## done")[1],
                  sub_txt)

            # 27. the file repeats "## Backlog": its second batch of tasks
            #      must show up in the one Backlog column, and the next
            #      rewrite must leave a single heading behind
            check("tasks from a duplicate section stay on the board",
                  page.locator('.list[data-section="Backlog"] .task').count() == 2
                  and page.locator(".task", has_text="Also in backlog").count() == 1,
                  page.locator('.list[data-section="Backlog"] .task').count())
            r = post_raw(json.dumps({"project": project2_name,
                                     "action": "add", "section": "Backlog",
                                     "text": "After the merge"}))
            sub_txt = read_todo(project2_dir)
            check("rewrite collapses the duplicate heading",
                  r == 200 and sub_txt.count("## Backlog") == 1
                  and "Also in backlog" in sub_txt and "After the merge" in sub_txt,
                  sub_txt)

            # 28. tabs and active tab survive reload
            page.reload()
            page.wait_for_selector(".task")
            check("tabs persist after reload", page.locator("#tab-list .tab").count() == 2)
            check("active tab restored after reload",
                  page.locator(".tab.active .name").inner_text() == project2_name
                  and page.locator(".task", has_text="Sub task").count() == 1)

            # 29. the URL is the single source of the active project: a
            #      stale tb-active must neither steer a bare reload nor be
            #      written back by the app
            page.evaluate(
                "() => localStorage.setItem('tb-active', "
                + json.dumps(str(project2_dir)) + ")")
            page.evaluate("""() => {
                const u = new URL(location.href);
                u.searchParams.delete('project');
                history.replaceState(null, '', u);
            }""")
            page.reload()
            page.wait_for_selector("#tab-list .tab")
            check("bare reload opens the first tab, tb-active ignored",
                  page.locator(".tab.active .name").inner_text() == project1_name,
                  page.locator(".tab.active .name").inner_text())
            page.locator(".tab", has_text=project2_name).click()
            check("tb-active stays unread after a tab switch",
                  page.evaluate("localStorage.getItem('tb-active')") is None,
                  page.evaluate("localStorage.getItem('tb-active')"))

            # 30. switching tabs changes board and URL
            page.locator('.tab[data-i="0"]').click()
            try:
                page.locator(".task", has_text="Fresh task from UI").wait_for(timeout=4000)
                check("switch back to first tab", True)
            except Exception as e:
                check("switch back to first tab", False, e)
            from urllib.parse import urlparse, parse_qs
            active_url = parse_qs(urlparse(page.url).query).get("project", [""])[0]
            check("URL follows active tab", active_url == project1_name, active_url)

            # 31. dragging a tab along the strip changes the tab order and
            #      nothing else: the active project and the URL stay put
            res = page.evaluate(TAB_DRAG_JS, [project2_name, project1_name, "before"])
            time.sleep(0.3)
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("dragging a tab before another reorders the strip",
                  res == "ok" and names == [project2_name, project1_name], (res, names))
            check("tab reorder keeps the active project",
                  page.locator(".tab.active .name").inner_text() == project1_name
                  and page.locator(".task", has_text="Fresh task from UI").count() == 1,
                  page.locator(".tab.active .name").inner_text())
            saved_tabs = page.evaluate("JSON.parse(localStorage.getItem('tb-tabs'))")
            check("tab order is saved",
                  [t["name"] for t in saved_tabs] == [project2_name, project1_name], saved_tabs)
            page.reload()
            page.wait_for_selector("#tab-list .tab")
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("tab order survives reload", names == [project2_name, project1_name], names)
            res = page.evaluate(TAB_DRAG_JS, [project2_name, project1_name, "after"])
            time.sleep(0.3)
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("dragging a tab to the end restores the order",
                  res == "ok" and names == [project1_name, project2_name], (res, names))

            # 32. tab label stays centred (no close ✕ on the tab)
            check("tab has no close button",
                  page.locator(".tab .x, .tab [data-close]").count() == 0,
                  page.locator(".tab .x, .tab [data-close]").count())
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

            # 33. Phase 3: skill script edits TODO.md -> browser updates over SSE
            if not os.path.isfile(BOARD_PY):
                print("SKIP skill script not installed:", BOARD_PY)
            else:
                r = subprocess.run(
                    [sys.executable, BOARD_PY, "done", "External push",
                     "--project", project1_name],
                    capture_output=True, text=True, encoding="utf-8")
                check("skill /done moves task to Done",
                      r.returncode == 0
                      and "External push" in section_text(project1_dir, "Done"),
                      r.stdout + r.stderr)
                try:
                    page.locator('.list[data-section="Done"] .task',
                                 has_text="External push").wait_for(timeout=4000)
                    check("skill edit reaches browser over SSE", True)
                except Exception as e:
                    check("skill edit reaches browser over SSE", False, e)
                r = subprocess.run(
                    [sys.executable, BOARD_PY, "stats", "--project", project1_name],
                    capture_output=True, text=True, encoding="utf-8")
                check("skill stats reads the open project",
                      r.returncode == 0
                      and "Project: %s" % project1_name in r.stdout
                      and "not processed" in r.stdout,
                      r.stdout)

            # 34. closing a tab via the projects modal activates the neighbor,
            #     then closing the last tab shows the empty state
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.locator('input[data-project="%s"]' % project1_name).uncheck()
            check("uncheck keeps projects modal open",
                  page.locator("#projects-modal").is_visible())
            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")
            try:
                page.locator(".task", has_text="Sub task").wait_for(timeout=4000)
                neighbor_ok = True
            except Exception:
                neighbor_ok = False
            check("closing active tab activates neighbor",
                  page.locator("#tab-list .tab").count() == 1 and neighbor_ok)
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.locator('input[data-project="%s"]' % project2_name).uncheck()
            check("uncheck keeps projects modal open",
                  page.locator("#projects-modal").is_visible())
            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")
            check("empty state after closing last tab",
                  page.locator("#empty-add").count() == 1)
            check("SSE dot hidden without project", page.locator("#conn").is_hidden())

            # 35. empty state button opens the projects modal, Escape closes it
            page.click("#empty-add")
            page.wait_for_selector("#projects-modal", state="visible")
            opened = not page.locator("#projects-modal").is_hidden()
            page.keyboard.press("Escape")
            time.sleep(0.2)
            check("empty-state button opens projects modal, Escape closes",
                  opened and page.locator("#projects-modal").is_hidden())

            # 36. F5 after closing the last tab must stay empty —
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

            # 37. a stale ?project= left in the URL must NOT resurrect a
            # closed project on reload (another board tab's F5 used to)
            page.evaluate(
                """() => {
                    const u = new URL(location.href);
                    u.searchParams.set('project', 'legacy-project');
                    history.replaceState(null, '', u);
                }""")
            page.reload()
            time.sleep(0.3)
            check("stale project param in URL does not resurrect on F5",
                  page.locator("#empty-add").count() == 1
                  and page.locator("#tab-list .tab").count() == 0,
                  page.locator("#tab-list .tab").count())

            # 38. create a new project from the projects modal, open it
            page.click("#empty-add")
            page.wait_for_selector("#projects-modal", state="visible")
            page.click("#projects-create")
            page.wait_for_selector("#create-modal", state="visible")
            page.fill("#create-name", "created-in-test")
            page.click("#create-ok")
            page.wait_for_selector("#create-modal", state="hidden")
            page.wait_for_selector('input[data-project="created-in-test"]')
            page.locator('input[data-project="created-in-test"]').check()
            check("new project modal stays open after check",
                  page.locator("#projects-modal").is_visible())
            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")
            check("new project opens as a tab",
                  page.locator("#tab-list .tab").count() == 1
                  and page.locator(".tab.active .name").inner_text() == "created-in-test",
                  page.locator("#tab-list .tab").count())
            # close it again: the resource-limit checks below assume no tab
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.locator('input[data-project="created-in-test"]').uncheck()
            check("new project modal stays open after uncheck",
                  page.locator("#projects-modal").is_visible())
            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")
            page.wait_for_selector("#empty-add")

            # 39. favicon: linked in the head and served as image/svg+xml
            check("favicon link tag present",
                  page.locator('link[rel="icon"][href="/favicon.svg"]').count() == 1)
            r = page.request.get("http://localhost:%d/favicon.svg" % PORT)
            check("favicon.svg served with svg content type",
                  r.status == 200 and "image/svg+xml" in (r.headers.get("content-type") or ""),
                  (r.status, r.headers.get("content-type")))

            # 39b. installable web manifest: linked, served as manifest+json,
            #      and icons of 192 and 512 px present as PNG
            check("manifest link tag present",
                  page.locator('link[rel="manifest"][href="/manifest.webmanifest"]').count() == 1)
            r = page.request.get("http://localhost:%d/manifest.webmanifest" % PORT)
            manifest = r.json() if r.status == 200 else {}
            icon_sizes = {i.get("sizes") for i in manifest.get("icons", [])}
            check("manifest served with required members",
                  r.status == 200
                  and "manifest+json" in (r.headers.get("content-type") or "")
                  and manifest.get("name")
                  and manifest.get("start_url")
                  and manifest.get("display")
                  and {"192x192", "512x512"} <= icon_sizes,
                  (r.status, r.headers.get("content-type"), manifest))
            for size in (192, 512):
                r = page.request.get("http://localhost:%d/icon-%d.png" % (PORT, size))
                body = r.body() if r.status == 200 else b""
                px = (int.from_bytes(body[16:20], "big"), int.from_bytes(body[20:24], "big")) if len(body) > 24 else (0, 0)
                check(f"icon-{size}.png served as image/png of {size}x{size}",
                      r.status == 200 and "image/png" in (r.headers.get("content-type") or "")
                      and px == (size, size),
                      (r.status, r.headers.get("content-type"), px))

            # 40. resource limits: no watcher on a drive root, folder state
            #     released after the last client leaves, SSE connection cap.
            #     The open tab holds one stream (project1).
            # The tabs were closed earlier, so open a fresh SSE stream for
            # project1 before checking that a watcher is attached.
            p1_resp = sse_open(PORT, project1_name)
            st = api_state(PORT)
            # Find the entry for project1
            project1_path = str(project1_dir).lower()
            mine = next(
                (f for f in st["projects"]
                 if f["folder"].lower() == project1_path),
                None)
            check("attached client gets a folder watcher",
                  mine is not None and mine["watcher"] is True
                  and mine["clients"] == 1,
                  mine)

            watched = base_dir / "watchtarget"
            watched.mkdir(exist_ok=True)
            (watched / "TODO.md").write_text(
                "# Tasks\n\n## Backlog\n- Watched task\n",
                encoding="utf-8", newline="\n")
            # Create project via API
            req = urllib.request.Request(
                "http://localhost:%d/api/projects" % PORT,
                data=json.dumps({"name": "watchtarget"}).encode("utf-8"),
                headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=5) as r:
                r.read()
            wt_resp = sse_open(PORT, "watchtarget")
            st = api_state(PORT)
            wt_entry = next((f for f in st["projects"]
                             if f["folder"].lower() == str(watched).lower()), None)
            check("attached client gets a folder watcher (second project)",
                  wt_entry is not None and wt_entry["watcher"] is True
                  and wt_entry["clients"] == 1,
                  wt_entry)
            wt_resp.close()
            released = False
            end = time.time() + 4.0
            while time.time() < end:
                st = api_state(PORT)
                if not any(f["folder"].lower() == str(watched).lower()
                           for f in st["projects"]):
                    released = True
                    break
                time.sleep(0.1)
            check("folder state released after the last client leaves",
                  released)
            p1_resp.close()
            time.sleep(0.2)  # release project1 watcher before the cap test

            # fill streams up to the cap (MAX_SSE_CLIENTS=5), then refuse
            raw = []
            for _ in range(10):
                if api_state(PORT)["sse"] >= 5:
                    break
                raw.append(sse_open(PORT, "watchtarget"))
            st = api_state(PORT)
            try:
                extra = sse_open(PORT, "watchtarget")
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
            released = False
            end = time.time() + 6.0
            while time.time() < end:
                st = api_state(PORT)
                gone = not any(f["folder"].lower() == str(watched).lower()
                               for f in st["projects"])
                if st["sse"] <= 1 and gone:
                    released = True
                    break
                time.sleep(0.1)
            check("closed SSE streams release their slots and watchers",
                  released, (st["sse"],
                             [f["folder"] for f in st["projects"]]))

            # wait for the server to notice the closed streams before opening
            # a new one, otherwise the SSE client cap (5) can spuriously refuse
            # a read error at connect time must fail the request instead of
            # leaking a cap slot and a folder watcher: cleanup used to be
            # registered only after the initial board read
            p1_resp2 = sse_open(PORT, project1_name)  # keep one live client
            broken = base_dir / "brokentarget"
            broken.mkdir(exist_ok=True)
            (broken / "TODO.md").mkdir(exist_ok=True)  # a directory: EISDIR
            req = urllib.request.Request(
                "http://localhost:%d/api/projects" % PORT,
                data=json.dumps({"name": "brokentarget"}).encode("utf-8"),
                headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=5) as r:
                r.read()
            settled = False
            end = time.time() + 6.0
            while time.time() < end:
                if api_state(PORT)["sse"] == 1:
                    settled = True
                    break
                time.sleep(0.1)
            for _ in range(3):
                try:
                    sse_open(PORT, "brokentarget").close()
                except Exception:
                    pass  # the failed connect is the expected outcome
            st = api_state(PORT)
            leak = next((f for f in st["projects"]
                         if f["folder"].lower() == str(broken).lower()), None)
            check("SSE read error settles before probing", settled, st["sse"])
            check("SSE read error leaks no slot and no watcher",
                  st["sse"] == 1 and leak is None, (st["sse"], leak))
            p1_resp2.close()
            shutil.rmtree(broken, ignore_errors=True)

            # 41. the open project's folder disappears: reloading the page
            #     fails to load it and the board must not keep the previous
            #     project's cards on screen. Re-open project1 first: the tab
            #     tests above closed every tab, so the reload would otherwise
            #     show the plain empty state instead of a failed load.
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.locator('input[data-project="%s"]' % project1_name).check()
            check("check keeps projects modal open",
                  page.locator("#projects-modal").is_visible())
            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")
            page.locator(".tab", has_text=project1_name).click()
            time.sleep(0.4)
            shutil.rmtree(project1_dir, ignore_errors=True)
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
                  and "Failed to load" in page.locator("#notice").inner_text())
            check("failed load shows its own state with a Retry button",
                  page.locator("#retry-load").is_visible()
                  and project1_name in page.locator("#board .empty").inner_text())
            time.sleep(4.5)  # every error notice used to hide after 4s
            check("failed-load notice does not fade by itself",
                  page.locator("#notice").is_visible())

            # New: when the folder is gone, the UI must offer to recreate the project
            # or to close its tab.
            check('failed load shows Create project button',
                  page.locator('#recreate-project').is_visible(),
                  'button id="recreate-project" type="button"')
            check('failed load shows Close tab button',
                  page.locator('#close-failed-tab').is_visible(),
                  'button id="close-failed-tab" class="ghost" type="button"')

            # Retry re-issues the load for the same project: bring the folder
            # back and the board loads without a page reload
            project1_dir.mkdir(parents=True, exist_ok=True)
            (project1_dir / "TODO.md").write_text(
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

            # New: recreating the project brings the board back without a reload.
            check('recreate button is gone after load',
                  page.locator('#recreate-project').count() == 0)
            shutil.rmtree(project1_dir, ignore_errors=True)
            page.reload()
            page.locator("#recreate-project").wait_for(state="visible", timeout=4000)
            page.click("#recreate-project")
            loaded2 = False
            end = time.time() + 5.0
            while time.time() < end:
                if page.locator("#board .col").count() == 4:
                    loaded2 = True
                    break
                time.sleep(0.2)
            check('Create project recreates the folder and loads the board',
                  loaded2 and page.locator('#retry-load').count() == 0
                  and page.locator('#notice').is_hidden(),
                  (loaded2, page.locator('#board').inner_text()[:80]))

            # New: closing the failed tab closes every tab.
            shutil.rmtree(project1_dir, ignore_errors=True)
            page.reload()
            page.locator("#close-failed-tab").wait_for(state="visible", timeout=4000)
            page.click("#close-failed-tab")
            check('closing failed tab closes every tab',
                  page.locator('.tab').count() == 0,
                  'tabs: ' + str(page.locator('.tab').count()))
            check('empty board shown after closing last tab',
                  page.locator('#board .empty').is_visible()
                  and 'No project open' in page.locator('#board').inner_text())

            # 42. verify project list in modal still works after all this
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.wait_for_selector("#projects-list .proj-row")
            check("projects modal still works", page.locator("#projects-list .proj-row").count() >= 1)
            page.click("#projects-close")

            # 43. settings button opens the settings modal, Escape closes it
            page.click("#settings-btn")
            page.wait_for_selector("#settings-modal", state="visible")
            check("settings button opens settings modal",
                  page.locator("#settings-modal").is_visible())
            check("settings shows vertical tab rail on the left",
                  page.locator("#settings-nav").is_visible())
            check("general tab is the default settings tab",
                  page.locator("#settings-tab-general").get_attribute("aria-selected") == "true")
            check("general tab hides the restart server button",
                  page.locator("#settings-restart").is_hidden())
            check("general tab hides the LAN access toggle",
                  page.locator("#lan-access").is_hidden())
            page.locator("#settings-tab-theme").click()
            page.wait_for_selector("#settings-body .theme-options", state="visible")
            check("theme tab renders the theme picker",
                  page.locator("#settings-body .theme-opt[data-theme]").count() == 2)
            check("theme tab renders the tabs position picker",
                  page.locator("#settings-body .tabs-pos-opt").count() == 2)
            search_box_top = page.locator("#search").bounding_box()
            page.locator('#settings-body .tabs-pos-opt[data-tabs-pos="left"]').click()
            check("tabs position left applies the left rail",
                  page.evaluate("() => document.body.classList.contains('tabs-left')"))
            search_box_left = page.locator("#search").bounding_box()
            check("search field keeps its place in left tabs mode",
                  search_box_top == search_box_left,
                  f"{search_box_top} != {search_box_left}")
            header_box = page.locator("header").bounding_box()
            tabs_box = page.locator("#tabs").bounding_box()
            check("left tabs rail starts right under the header",
                  tabs_box["y"] == header_box["y"] + header_box["height"],
                  f"{tabs_box} vs header {header_box}")
            # vertical drag reorder in left mode: open two projects, drag
            # project2 above project1 along Y, then drag it back below.
            # Earlier steps deleted the project1 folder; recreate it here.
            create_test_project(base_dir, project1_name)
            page.keyboard.press("Escape")
            page.wait_for_selector("#settings-modal", state="hidden")
            page.click("#add-tab")
            page.wait_for_selector("#projects-modal", state="visible")
            page.locator('input[data-project="%s"]' % project1_name).check()
            page.locator('input[data-project="%s"]' % project2_name).check()
            page.click("#projects-close")
            page.wait_for_selector("#projects-modal", state="hidden")
            page.wait_for_selector("#tab-list .tab")
            check("tab name aligns left in left tabs mode",
                  page.evaluate("() => getComputedStyle(document.querySelector('#tab-list .tab .name')).textAlign") == "left")
            check("tab text sits at the left edge in left tabs mode",
                  page.evaluate("""() => {
                    const tab = document.querySelector('#tab-list .tab');
                    const range = document.createRange();
                    range.selectNodeContents(tab.querySelector('.name'));
                    const textLeft = range.getBoundingClientRect().left;
                    return Math.abs(textLeft - (tab.getBoundingClientRect().left + 13)) <= 1;
                  }"""))
            res = page.evaluate(TAB_DRAG_JS, [project2_name, project1_name, "before"])
            time.sleep(0.3)
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("dragging a tab up in left mode reorders the rail",
                  res == "ok" and names == [project2_name, project1_name], (res, names))
            res = page.evaluate(TAB_DRAG_JS, [project2_name, project1_name, "after"])
            time.sleep(0.3)
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("dragging a tab down in left mode restores the order",
                  res == "ok" and names == [project1_name, project2_name], (res, names))
            page.reload()
            page.wait_for_selector("#add-tab")
            check("tabs position left persists after reload",
                  page.evaluate("() => document.body.classList.contains('tabs-left')"))
            check("tabs toggle is visible in left tabs mode",
                  page.locator("#tabs-toggle").is_visible())
            active_name = page.evaluate(
                "() => document.querySelector('#tab-list .tab.active .name').textContent")
            check("left rail collapse is animated",
                  "padding-left" in page.evaluate("() => getComputedStyle(document.body).transitionProperty")
                  and "transform" in page.evaluate("() => getComputedStyle(document.querySelector('#tabs')).transitionProperty"))
            page.locator("#tabs-toggle").click()
            check("tabs toggle collapses the left rail",
                  wait_body_padding_left(page, "0px")
                  and page.evaluate("() => document.body.classList.contains('tabs-collapsed')")
                  and wait_hidden(page, "#tabs")
                  and page.evaluate("() => getComputedStyle(document.body).paddingLeft") == "0px"
                  and page.locator("#tabs-toggle").get_attribute("aria-expanded") == "false")
            check("collapsed rail shows the active project name",
                  page.locator("#tabs-active-name").is_visible()
                  and page.locator("#tabs-active-name").inner_text() == active_name,
                  (page.locator("#tabs-active-name").inner_text(), active_name))
            page.locator("#tabs-toggle").click()
            check("tabs toggle expands the left rail",
                  wait_body_padding_left(page, "232px")
                  and not page.evaluate("() => document.body.classList.contains('tabs-collapsed')")
                  and page.locator("#tabs").is_visible()
                  and page.evaluate("() => getComputedStyle(document.body).paddingLeft") == "232px"
                  and page.locator("#tabs-toggle").get_attribute("aria-expanded") == "true")
            page.locator("#tabs-toggle").click()
            page.reload()
            page.wait_for_selector("#tabs-toggle", state="visible")
            time.sleep(0.3)
            check("collapsed rail persists after reload",
                  wait_body_padding_left(page, "0px", timeout=4.0)
                  and page.evaluate("() => document.body.classList.contains('tabs-collapsed')")
                  and wait_hidden(page, "#tabs")
                  and wait_hidden(page, "#tabs-resize")
                  and page.locator("#tabs-active-name").is_visible()
                  and page.locator("#tabs-active-name").inner_text() == active_name)
            page.locator("#tabs-toggle").click()
            check("tabs toggle expands the rail after reload",
                  wait_body_padding_left(page, "232px", timeout=4.0)
                  and not page.evaluate("() => document.body.classList.contains('tabs-collapsed')")
                  and page.locator("#tabs").is_visible())
            check("tabs resize handle is visible in left tabs mode",
                  page.locator("#tabs-resize").is_visible())
            drag_tabs_resize(page, 68)
            check("dragging the resize handle widens the left rail",
                  wait_body_padding_left(page, "300px")
                  and abs(page.locator("#tabs").bounding_box()["width"] - 300) <= 1)
            page.reload()
            page.wait_for_selector("#tabs-resize", state="visible")
            check("rail width persists after reload",
                  wait_body_padding_left(page, "300px"))
            drag_tabs_resize(page, 1000)
            check("rail width stops at the maximum",
                  wait_body_padding_left(page, "480px"))
            drag_tabs_resize(page, -1000)
            check("rail width stops at the minimum",
                  wait_body_padding_left(page, "160px"))
            drag_tabs_resize(page, 72)
            check("rail width returns to the default",
                  wait_body_padding_left(page, "232px"))
            page.click("#settings-btn")
            page.locator("#settings-tab-theme").click()
            page.wait_for_selector("#settings-body .tabs-pos-opt", state="visible")
            page.locator('#settings-body .tabs-pos-opt[data-tabs-pos="top"]').click()
            check("tabs position top restores the default layout",
                  not page.evaluate("() => document.body.classList.contains('tabs-left')"))
            check("tabs toggle hides in top tabs mode",
                  page.locator("#tabs-toggle").is_hidden()
                  and page.locator("#tabs-resize").is_hidden())
            check("tab name aligns center in top tabs mode",
                  page.evaluate("() => getComputedStyle(document.querySelector('#tab-list .tab .name')).textAlign") == "center")
            page.locator("#settings-tab-lan").click()
            page.wait_for_selector("#settings-body #lan-access", state="visible")
            check("lan tab renders the LAN access toggle",
                  page.locator("#lan-access").is_visible())
            check("lan tab hides the server port",
                  page.locator("#settings-body label", has_text="Server port").count() == 0)
            check("lan tab is selected before system",
                  page.locator("#settings-tab-lan").get_attribute("aria-selected") == "true")
            page.locator("#settings-tab-system").click()
            check("system tab renders the server status",
                  page.locator("#settings-body .chip.done").is_visible())
            check("system tab renders the server port",
                  page.locator("#settings-body label", has_text="Server port").count() == 1)
            check("system tab shows the port as a number field",
                  page.locator("#server-port").get_attribute("type") == "number")
            check("PORT env var locks the port field",
                  page.locator("#server-port").is_disabled())
            check("system tab shows the restart server button",
                  page.locator("#settings-restart").is_visible())
            page.keyboard.press("Escape")
            page.wait_for_selector("#settings-modal", state="hidden")
            check("Escape closes settings modal",
                  page.locator("#settings-modal").is_hidden())

            # 44. tabs saved as full paths by an older build must fall back to
            # the folder name instead of failing with "invalid project name"
            page.evaluate("""(name) => {
                localStorage.setItem('tb-tabs', JSON.stringify([
                    {name: 'C:/legacy/folder/' + name, path: 'C:/legacy/folder/' + name},
                ]));
            }""", project1_name)
            page.reload()
            page.wait_for_selector("#tab-list .tab")
            names = page.evaluate(
                "() => [...document.querySelectorAll('#tab-list .tab .name')].map((e) => e.textContent)")
            check("legacy path tabs fall back to the folder name",
                  names == [project1_name], names)
            notice_text = page.evaluate(
                "() => { const n = document.querySelector('#notice'); return n.hidden ? '' : n.textContent; }")
            check("legacy path tab loads without an invalid-name error",
                  "invalid project name" not in notice_text, notice_text)

            print("\n%d/%d passed" % (sum(r[1] for r in results), len(results)))
            return 1 if any(not r[1] for r in results) else 0
    finally:
        srv.terminate()
        # Cleanup test project dirs
        for d in [project1_dir, project2_dir]:
            shutil.rmtree(d, ignore_errors=True)
        for leftover in ["created-in-test", "watchtarget", "brokentarget",
                         locals().get("created_name", "")]:
            if not leftover:
                continue
            p = base_dir / leftover
            shutil.rmtree(p, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())