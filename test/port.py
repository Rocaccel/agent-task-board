# Server port tests: the port saved in config.json must be the one the server
# listens on, a POST to /api/config must validate and persist it, and a restart
# must move the running server to the new port.
# Self-contained: temp home + temp projects directory, no PORT env var.
# Run: python test/port.py
import json
import os
import pathlib
import shutil
import signal
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

from playwright.sync_api import sync_playwright

PROJECT = pathlib.Path(__file__).resolve().parents[1]
PORT = 3014
NEW_PORT = 3015
UI_PORT = 3016

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS " + name)
    else:
        failed += 1
        print("FAIL " + name + ((" | " + str(detail)) if detail else ""))


def request(port, path, method="GET", payload=None, timeout=5):
    headers = {}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        "http://127.0.0.1:%d%s" % (port, path),
        data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def wait_ready(port, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        code, _ = request(port, "/api/config", timeout=1)
        if code == 200:
            return True
        time.sleep(0.2)
    return False


def wait_down(port, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        if request(port, "/api/config", timeout=1)[0] == 0:
            return True
        time.sleep(0.2)
    return False


def pids_on_port(port):
    out = subprocess.run(["netstat", "-ano", "-p", "tcp"],
                         capture_output=True, text=True).stdout
    pids = set()
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[3] == "LISTENING" \
                and parts[1].endswith(":%d" % port):
            pids.add(int(parts[4]))
    return pids


def kill_port(port):
    for pid in pids_on_port(port):
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass


home = pathlib.Path(tempfile.mkdtemp(prefix="tb-port-home-"))
BASE = pathlib.Path(tempfile.mkdtemp(prefix="tb-port-base-"))
cfg_dir = home / ".task-board"
cfg_dir.mkdir()
cfg_file = cfg_dir / "config.json"
cfg_file.write_text(json.dumps(
    {"baseDir": str(BASE), "lanAccess": False, "port": PORT}, indent=2),
    encoding="utf-8")

env = dict(os.environ, USERPROFILE=str(home), HOME=str(home),
           TODO_BASE_DIR=str(BASE))
env.pop("PORT", None)
srv = subprocess.Popen(["node", "server.js"], cwd=PROJECT, env=env,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
new_pid = None
try:
    if not wait_ready(PORT):
        raise SystemExit("server did not start on port %d" % PORT)

    code, body = request(PORT, "/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("server listens on the port saved in config.json",
          code == 200 and cfg.get("port") == PORT, (code, body))
    check("accepted port is reported as the saved one",
          cfg.get("savedPort") == PORT, cfg)
    check("PORT env var is reported as unset", cfg.get("portFromEnv") is False, cfg)

    for bad in (0, 70000, "3016", 3015.5, True):
        code, body = request(PORT, "/api/config", method="POST",
                             payload={"baseDir": str(BASE), "port": bad})
        check("invalid port %r refused with 400" % (bad,), code == 400, (code, body))

    code, body = request(PORT, "/api/config", method="POST",
                         payload={"baseDir": str(BASE), "port": NEW_PORT})
    saved = json.loads(body) if code == 200 else {}
    check("POST /api/config saves the port",
          code == 200 and saved.get("savedPort") == NEW_PORT, (code, body))
    check("running port is unchanged before restart",
          saved.get("port") == PORT, saved)
    check("port change marks a restart as required",
          saved.get("restartRequired") is True, saved)
    stored = json.loads(cfg_file.read_text(encoding="utf-8"))
    check("port is written to config.json", stored.get("port") == NEW_PORT, stored)

    code, body = request(PORT, "/api/restart", method="POST", payload={})
    resp = json.loads(body) if code == 200 else {}
    new_pid = resp.get("pid")
    check("restart accepts the request", code == 200, (code, body))
    check("old port is released", wait_down(PORT))
    check("server comes back on the new port", wait_ready(NEW_PORT))

    code, body = request(NEW_PORT, "/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("server reports the new port after restart",
          code == 200 and cfg.get("port") == NEW_PORT, (code, body))
    check("saved port survives the restart",
          cfg.get("savedPort") == NEW_PORT, cfg)

    # Browser flow: edit the port in the UI, save, restart from the System tab
    # and follow the page to the new port.
    with sync_playwright() as p:
        try:
            browser = p.chromium.launch(channel="msedge")
        except Exception as e:
            print("msedge unavailable (%s), trying bundled chromium" % e)
            browser = p.chromium.launch()
        page = browser.new_page()
        page.goto("http://localhost:%d/" % NEW_PORT)
        page.click("#settings-btn")
        page.wait_for_selector("#settings-tab-system")
        page.locator("#settings-tab-system").click()
        page.wait_for_selector("#server-port")
        check("port field is editable without PORT env",
              page.locator("#server-port").is_enabled())
        page.fill("#server-port", str(UI_PORT))
        page.locator("#settings-save").click()
        page.wait_for_selector("#settings-modal", state="hidden")

        page.click("#settings-btn")
        page.wait_for_selector("#settings-tab-system")
        page.locator("#settings-tab-system").click()
        page.wait_for_selector("#server-port")
        check("saved port is shown before the restart",
              page.input_value("#server-port") == str(UI_PORT))
        check("pending port change is announced",
              str(UI_PORT) in (page.text_content("#settings-body") or ""))

        page.locator("#settings-restart").click()
        page.wait_for_url("http://localhost:%d/**" % UI_PORT, timeout=30000)
        check("browser follows the server to the new port",
              ":%d/" % UI_PORT in page.url, page.url)
        browser.close()

    code, body = request(UI_PORT, "/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("UI restart moved the server to the new port",
          code == 200 and cfg.get("port") == UI_PORT, (code, body))
finally:
    srv.terminate()
    try:
        srv.wait(timeout=10)
    except subprocess.TimeoutExpired:
        srv.kill()
    if new_pid:
        try:
            os.kill(new_pid, signal.SIGTERM)
        except OSError:
            pass
    kill_port(UI_PORT)

shutil.rmtree(home, ignore_errors=True)
shutil.rmtree(BASE, ignore_errors=True)

print("\n%d/%d passed" % (passed, passed + failed))
raise SystemExit(1 if failed else 0)
