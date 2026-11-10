# SSE reconnect test: server restart -> EventSource reconnects, board reloads.
# Starts its own server instance on PORT 3010. Run: python tb-reconnect.py
import os
import pathlib
import subprocess
import time
import urllib.parse

from playwright.sync_api import sync_playwright

PROJECT = str(pathlib.Path(__file__).resolve().parents[1])
FOLDER = r"C:\Users\ser\AppData\Local\Temp\opencode\tb-test"
PORT = 3010
URL = "http://localhost:%d/?folder=%s" % (PORT, urllib.parse.quote(FOLDER))


def start_server():
    env = dict(os.environ, PORT=str(PORT))
    return subprocess.Popen(
        ["node", "server.js"], cwd=PROJECT, env=env,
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
    srv = start_server()
    time.sleep(1.0)
    failed = False
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel="msedge")
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.goto(URL)
            page.wait_for_selector(".task")
            ok1 = wait_conn(page, True)
            print(("PASS " if ok1 else "FAIL ") + "initial SSE connect")

            srv.terminate()
            srv.wait(timeout=5)
            ok2 = wait_conn(page, False)
            print(("PASS " if ok2 else "FAIL ") + "connection loss detected")
            failed |= not (ok1 and ok2)

            srv = start_server()
            time.sleep(1.0)
            ok3 = wait_conn(page, True)
            print(("PASS " if ok3 else "FAIL ") + "auto-reconnect after restart")
            failed |= not ok3

            # board still interactive after reconnect
            task = page.locator(".task").first
            n_before = page.locator(".task").count()
            task.click()
            time.sleep(1.0)
            ok4 = page.locator(".task").count() == n_before
            print(("PASS " if ok4 else "FAIL ") + "board still interactive after reconnect")
            failed |= not ok4
            browser.close()
    finally:
        if srv.poll() is None:
            srv.terminate()
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
