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
import sys
import tempfile
import time
import urllib.error
import urllib.request

from playwright.sync_api import sync_playwright

PROJECT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from server_binary import build_binary

GO_BINARY = build_binary()
PORT = 3014
NEW_PORT = 3015
UI_PORT = 3016
LOCK_PORT = 3017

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
srv = subprocess.Popen([str(GO_BINARY), "serve"], cwd=PROJECT, env=env,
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
        check("restart hint follows the typed port",
              str(UI_PORT) in (page.text_content("#port-hint") or ""))

        # One click on Restart must save the typed port and move the server.
        page.locator("#settings-restart").click()
        page.wait_for_url("http://localhost:%d/**" % UI_PORT, timeout=30000)
        check("browser follows the server to the new port",
              ":%d/" % UI_PORT in page.url, page.url)
        browser.close()

    code, body = request(UI_PORT, "/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("UI restart moved the server to the new port",
          code == 200 and cfg.get("port") == UI_PORT, (code, body))
    stored = json.loads(cfg_file.read_text(encoding="utf-8"))
    check("UI restart saved the typed port",
          stored.get("port") == UI_PORT, stored)

    # A --port flag pins the port the same way the PORT env var does: the
    # saved config cannot move it. The field must lock, the restart probe
    # must stay on the running port, and the page must come back.
    locked_srv = subprocess.Popen(
        [str(GO_BINARY), "serve", "--port", str(LOCK_PORT)],
        cwd=PROJECT, env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    locked_boot = None
    try:
        if not wait_ready(LOCK_PORT):
            raise SystemExit("server did not start on --port %d" % LOCK_PORT)
        code, body = request(LOCK_PORT, "/api/config")
        cfg = json.loads(body) if code == 200 else {}
        check("--port is reported as locked",
              cfg.get("portLocked") is True and cfg.get("portFromEnv") is False, cfg)
        check("--port wins over the saved port",
              cfg.get("port") == LOCK_PORT and cfg.get("savedPort") == LOCK_PORT, cfg)
        locked_boot = cfg.get("bootId")

        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(channel="msedge")
            except Exception as e:
                print("msedge unavailable (%s), trying bundled chromium" % e)
                browser = p.chromium.launch()
            page = browser.new_page()
            page.goto("http://localhost:%d/" % LOCK_PORT)
            page.click("#settings-btn")
            page.wait_for_selector("#settings-tab-system")
            page.locator("#settings-tab-system").click()
            page.wait_for_selector("#server-port")
            check("port field is locked by --port",
                  page.locator("#server-port").is_disabled())
            check("locked hint names the --port flag",
                  "--port" in (page.text_content("#port-hint") or ""))
            page.locator("#settings-restart").click()
            # A same-port restart never changes the URL, so waiting for a
            # navigation would return at once and close the browser before
            # the restart request is sent. The new boot id is the signal.
            new_boot = None
            end = time.time() + 30
            while time.time() < end:
                time.sleep(0.5)
                c2, b2 = request(LOCK_PORT, "/api/config")
                if c2 == 200:
                    candidate = json.loads(b2).get("bootId")
                    if candidate and candidate != locked_boot:
                        new_boot = candidate
                        break
            check("browser stays on the --port port after restart",
                  new_boot is not None and ":%d/" % LOCK_PORT in page.url, page.url)
            browser.close()

        check("restart brought the server back on --port",
              new_boot is not None, new_boot)
        code, body = request(LOCK_PORT, "/api/config")
        cfg = json.loads(body) if code == 200 else {}
        check("restarted server reports the new boot id",
              code == 200 and cfg.get("bootId") == new_boot, (code, body))
        stored = json.loads(cfg_file.read_text(encoding="utf-8"))
        check("--port restart leaves the saved port untouched",
              stored.get("port") == UI_PORT, stored)
    finally:
        locked_srv.terminate()
        try:
            locked_srv.wait(timeout=10)
        except subprocess.TimeoutExpired:
            locked_srv.kill()
        kill_port(LOCK_PORT)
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
