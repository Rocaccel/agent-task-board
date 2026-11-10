# E2E test for the task board: click toggle, drag between columns,
# reorder within a column, add task, SSE push.
# Self-contained: starts its own server instance on PORT 3011.
# Run: python test/e2e.py   (requires playwright + chromium or Edge)
import os
import pathlib
import subprocess
import tempfile
import time
import urllib.parse

from playwright.sync_api import sync_playwright

PROJECT = pathlib.Path(__file__).resolve().parents[1]
FOLDER = pathlib.Path(tempfile.gettempdir()) / "task-board-e2e"
PORT = 3011
URL = "http://localhost:%d/?folder=%s" % (PORT, urllib.parse.quote(str(FOLDER)))

CANON = """# Tasks

## Backlog
- [ ] Alpha @high
- [ ] Beta @low

## In Progress
- [ ] Gamma @medium

## Done
- [x] Delta

## Blocked
- [ ] Epsilon @agent:designer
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

results = []


def check(name, cond, detail=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + ((" | " + str(detail)) if detail and not cond else ""))


def wait_file(marker, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        if marker in (FOLDER / "todo.md").read_text(encoding="utf-8"):
            return True
        time.sleep(0.1)
    return False


def section_text(name):
    txt = (FOLDER / "todo.md").read_text(encoding="utf-8")
    if "## " + name + "\n" not in txt:
        return ""
    return txt.split("## " + name + "\n")[1].split("## ")[0]


def main():
    FOLDER.mkdir(parents=True, exist_ok=True)
    (FOLDER / "todo.md").write_text(CANON, encoding="utf-8", newline="\n")

    env = dict(os.environ, PORT=str(PORT))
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

            # 1. click toggles status
            page.locator(".task", has_text="Alpha").first.click()
            check("click toggles [ ] -> [x]", wait_file("- [x] Alpha"))

            # 2. drag Backlog/Alpha to the top of In Progress (resets to [ ])
            res = page.evaluate(DRAG_JS, ["Alpha", "In Progress", 0.0])
            check("drag across columns", res == "ok" and wait_file("- [ ] Alpha"), res)
            time.sleep(0.3)
            ip = section_text("In Progress")
            check("dropped task is first in target column", ip.index("Alpha") < ip.index("Gamma"), ip)

            # 3. reorder within In Progress: move Alpha (now first) to the end
            res = page.evaluate(DRAG_JS, ["Alpha", "In Progress", 0.99])
            time.sleep(0.4)
            ip = section_text("In Progress")
            check("reorder within column", res == "ok" and ip.index("Gamma") < ip.index("Alpha"), ip)

            # 4. drag to Done marks [x]
            res = page.evaluate(DRAG_JS, ["Gamma", "Done", 0.0])
            check("drop into Done marks [x]", res == "ok" and wait_file("- [x] Gamma"), res)
            time.sleep(0.3)

            # 5. drag out of Blocked into Backlog, then into Blocked
            res = page.evaluate(DRAG_JS, ["Epsilon", "Backlog", 0.0])
            time.sleep(0.4)
            check("drag out of Blocked", res == "ok" and "Epsilon" in section_text("Backlog"), res)
            res = page.evaluate(DRAG_JS, ["Beta", "Blocked", 0.0])
            time.sleep(0.4)
            check("drop into Blocked", res == "ok" and "Beta" in section_text("Blocked"), res)

            # 6. add task via column input
            form = page.locator('.add[data-section="Backlog"] input')
            form.fill("Fresh task from UI")
            form.press("Enter")
            check("add task writes to file", wait_file("- [ ] Fresh task from UI"))
            time.sleep(0.3)
            check("added task visible on board",
                  page.locator(".task", has_text="Fresh task from UI").count() == 1)

            # 7. SSE: file change made externally appears without reload
            txt = (FOLDER / "todo.md").read_text(encoding="utf-8")
            (FOLDER / "todo.md").write_text(
                txt.replace("## Backlog\n", "## Backlog\n- [ ] External push @high\n", 1),
                encoding="utf-8", newline="\n")
            try:
                page.locator(".task", has_text="External push").wait_for(timeout=4000)
                check("SSE pushes external edit to browser", True)
            except Exception as e:
                check("SSE pushes external edit to browser", False, e)

            # 8. stats chips reflect counts
            stats = page.locator("#stats").inner_text()
            check("stats chips rendered", "Total" in stats and "Blocked" in stats, stats)

            browser.close()
    finally:
        if srv.poll() is None:
            srv.terminate()

    failed = [r for r in results if not r[1]]
    print("\n%d/%d passed" % (len(results) - len(failed), len(results)))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
