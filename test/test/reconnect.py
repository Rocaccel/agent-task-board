# SSE reconnect test: server restart -> EventSource reconnects, board reloads.
# Starts its own server instance on PORT 3010. Run: python test/reconnect.py
import os
import pathlib
import shutil
import subprocess
import sys
import time
import urllib.parse

from playwright.sync_api import sync_playwright

PROJECT = str(pathlib.Path(__file__).resolve().parents[2])
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from server_binary import build_binary

GO_BINARY = str(build_binary())
PORT = 3010
FIXTURE = "# Tasks\n\n## Backlog\n- Reconnect probe @low\n"

results = []


def check(name, ok, detail=""):
    """Record one PASS/FAIL line, same shape as e2e.py."""
    results.append(bool(ok))
    line = ("PASS " if ok else "FAIL ") + name
    if not ok and detail:
        line += " | " + str(detail)
    print(line)


def start_server():
    env = dict(os.environ, PORT=str(PORT))
    return subprocess.Popen(
        [GO_BINARY, "serve"], cwd=PROJECT, env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def wait_conn(page, want, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        cls = (page.locator("#conn").get_attribute("class") or "").split()
        if ("on" in cls) == want:
            return True
        time.sleep(0.2)
    return False


def main():
    base = pathlib.Path.home() / "agent-task-board"
    name = "reconnect-" + str(int(time.time() * 1000))[-6:]
    folder = base / name
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "TODO.md").write_text(
        FIXTURE, encoding="utf-8", newline="\n")
    url = "http://localhost:%d/?project=%s" % (PORT, urllib.parse.quote(name))
    srv = start_server()
    time.sleep(1.0)
    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(channel="msedge")
            except Exception as e:
                print("msedge unavailable (%s), trying bundled chromium" % e)
                browser = p.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.goto(url)
            page.wait_for_selector(".task")
            check("initial SSE connect", wait_conn(page, True))

            srv.terminate()
            srv.wait(timeout=5)
            check("connection loss detected", wait_conn(page, False))

            srv = start_server()
            time.sleep(1.0)
            check("auto-reconnect after restart", wait_conn(page, True))

            # board still interactive after reconnect: a click on the card
            # must cycle the priority tag through the restarted server
            n_before = page.locator(".task").count()
            page.locator(".task").first.click()
            time.sleep(1.0)
            after = page.locator(".task").first.inner_text()
            check("board still interactive after reconnect",
                  page.locator(".task").count() == n_before and "@mid" in after,
                  after)
            browser.close()
    finally:
        if srv.poll() is None:
            srv.terminate()
        shutil.rmtree(folder, ignore_errors=True)

    print("\n%d/%d passed" % (sum(results), len(results)))
    return 0 if all(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
