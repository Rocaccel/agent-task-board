# API contract tests without a browser: request guards, Host/Origin rules,
# project validation messages, input validation and the 409 branch — straight
# over HTTP. Browser flows live in e2e.py.
# Self-contained: starts its own server instance on PORT 3012.
# Run: python test/api.py
import json
import os
import pathlib
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

PROJECT = pathlib.Path(__file__).resolve().parents[1]
PORT = 3012
AUTOSTART_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
AUTOSTART_VALUE = "TaskBoard"

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS " + name)
    else:
        failed += 1
        print("FAIL " + name + ((" | " + str(detail)) if detail else ""))


def post_raw(project, payload, origin=None, ctype="application/json"):
    """POST to the board API bypassing the browser, to probe request guards."""
    headers = {"Content-Type": ctype}
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request(
        "http://localhost:%d/api/board" % PORT,
        data=payload.encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def post_config(payload, origin=None, ctype="application/json"):
    """POST to the config API bypassing the browser, to probe guards and saves."""
    headers = {"Content-Type": ctype}
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request(
        "http://localhost:%d/api/config" % PORT,
        data=payload.encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def post_restart(payload="{}", origin=None, ctype="application/json"):
    """POST to the restart API, returning (status, body)."""
    headers = {"Content-Type": ctype}
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request(
        "http://localhost:%d/api/restart" % PORT,
        data=payload.encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def wait_for_boot(old_boot, timeout=20):
    """Poll /api/config until a restarted server reports a new bootId."""
    end = time.time() + timeout
    while time.time() < end:
        code, body = get_raw("/api/config", timeout=2)
        if code == 200:
            try:
                data = json.loads(body)
            except ValueError:
                data = {}
            if data.get("bootId") and data["bootId"] != old_boot:
                return data
        time.sleep(0.2)
    return None


def delete_project(name):
    """DELETE /api/projects with a JSON body, returning (status, body)."""
    req = urllib.request.Request(
        "http://localhost:%d/api/projects" % PORT,
        data=json.dumps({"name": name}).encode("utf-8"),
        headers={"Content-Type": "application/json"}, method="DELETE")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def get_raw(path, origin=None, timeout=5):
    """GET a raw URL, optionally carrying a foreign Origin, to probe the
    same-origin guard on read routes that touch the fs or the watcher."""
    headers = {"Origin": origin} if origin else {}
    req = urllib.request.Request(
        "http://localhost:%d%s" % (PORT, path), headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def open_sse(project):
    """Open a raw SSE stream and return its socket after the headers."""
    s = socket.create_connection(("127.0.0.1", PORT), timeout=5)
    path = "/events?project=" + urllib.parse.quote(project)
    s.sendall(("GET %s HTTP/1.1\r\nHost: localhost:%d\r\n"
               "Connection: keep-alive\r\n\r\n" % (path, PORT)).encode("ascii"))
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = s.recv(4096)
        if not chunk:
            s.close()
            return None
        buf += chunk
    return s


def probe_host(host_header, path="/"):
    """Send a raw HTTP request with an arbitrary Host header (to forge a
    rebound domain) and return the response status as a string."""
    with socket.create_connection(("127.0.0.1", PORT), timeout=5) as s:
        s.sendall(("GET %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n"
                   % (path, host_header)).encode("ascii"))
        head = s.recv(128).decode("ascii", "replace")
    return head.split(" ")[1] if head.startswith("HTTP/") else "?"


def free_port():
    """A port the OS just called free, to avoid clashing with a live server."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_listening(port, timeout=10):
    """True once something accepts connections on the port."""
    end = time.time() + timeout
    while time.time() < end:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=1):
                return True
        except OSError:
            time.sleep(0.1)
    return False


def get_config_on(port):
    """GET /api/config from an arbitrary server instance."""
    req = urllib.request.Request("http://localhost:%d/api/config" % port)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return e.code, {}
    except (OSError, ValueError):
        return 0, {}


def post_config_on(port, payload):
    """POST /api/config to an arbitrary server instance."""
    req = urllib.request.Request(
        "http://localhost:%d/api/config" % port,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def post_logs_clear(port, origin=None, ctype="application/json"):
    """POST /api/logs/clear to an arbitrary server instance."""
    headers = {"Content-Type": ctype}
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request(
        "http://localhost:%d/api/logs/clear" % port,
        data=b"{}", headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def get_logs_clear(port):
    """GET /api/logs/clear, which must be refused."""
    req = urllib.request.Request("http://localhost:%d/api/logs/clear" % port)
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def raw_get(path, headers=None):
    """GET returning status, response headers and body bytes."""
    req = urllib.request.Request("http://localhost:%d%s" % (PORT, path),
                                 headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()
    except OSError:
        return 0, {}, b""


def autostart_value():
    """The current TaskBoard Run entry as (data, type) or None."""
    if os.name != "nt":
        return None
    import winreg
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, AUTOSTART_KEY, 0, winreg.KEY_READ)
    except OSError:
        return None
    try:
        return winreg.QueryValueEx(key, AUTOSTART_VALUE)
    except OSError:
        return None
    finally:
        key.Close()


def set_autostart_value(saved):
    """Put the Run entry back exactly as it was before the test."""
    if os.name != "nt":
        return
    import winreg
    try:
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, AUTOSTART_KEY, 0, winreg.KEY_SET_VALUE)
    except OSError:
        return
    try:
        if saved is None:
            try:
                winreg.DeleteValue(key, AUTOSTART_VALUE)
            except OSError:
                pass
        else:
            winreg.SetValueEx(key, AUTOSTART_VALUE, 0, saved[1], saved[0])
    finally:
        key.Close()


def autostart_tests():
    """Toggle the autostart setting through the config API and put both the
    config file and the Run key back the way they were."""
    if os.name != "nt":
        check("autostart runs on this platform", True, "skipped on non-Windows")
        return
    saved_entry = autostart_value()
    code, body = get_raw("/api/config")
    before = json.loads(body) if code == 200 else {}
    restore = {"baseDir": before.get("baseDir"), "lanAccess": before.get("lanAccess", False),
               "autoStart": before.get("autoStart", False), "pin": before.get("pin", "0000")}
    try:
        check("config reports the autostart flag",
              code == 200 and isinstance(before.get("autoStart"), bool)
              and isinstance(before.get("autoStartActive"), bool), (code, body))

        code, body = post_config_on(PORT, {"baseDir": before["baseDir"], "autoStart": True})
        after = json.loads(body) if code == 200 else {}
        entry = autostart_value()
        check("saving autostart=true registers the Run entry",
              code == 200 and after.get("autoStart") is True
              and after.get("autoStartActive") is True and entry is not None,
              (code, body, entry))

        code, body = post_config_on(PORT, {"baseDir": before["baseDir"], "autoStart": False})
        after = json.loads(body) if code == 200 else {}
        entry = autostart_value()
        check("saving autostart=false removes the Run entry",
              code == 200 and after.get("autoStart") is False
              and after.get("autoStartActive") is False and entry is None,
              (code, body, entry))

        code, body = post_config_on(PORT, {"baseDir": before["baseDir"], "autoStart": "yes"})
        check("autostart must be a boolean",
              code == 400 and "autoStart must be true or false" in body, (code, body))
    finally:
        post_config_on(PORT, restore)
        set_autostart_value(saved_entry)


def raw_call(method, path, host=None, body=None, ctype=None):
    """Send a raw request over the socket, so Host and method are exact."""
    if host is None:
        host = "localhost:%d" % PORT
    with socket.create_connection(("127.0.0.1", PORT), timeout=5) as s:
        head = "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n" % (method, path, host)
        if ctype:
            head += "Content-Type: %s\r\n" % ctype
        data = body.encode("utf-8") if body is not None else b""
        if body is not None:
            head += "Content-Length: %d\r\n" % len(data)
        s.sendall((head + "\r\n").encode("ascii") + data)
        buf = b""
        while True:
            chunk = s.recv(4096)
            if not chunk:
                break
            buf += chunk
        text = buf.decode("utf-8", "replace")
    return text.split(" ")[1] if text.startswith("HTTP/") else "?"


def native_dialog_tests():
    """Refusals for the folder picker and the desktop shortcut. The happy
    paths open a dialog or touch the desktop, so they stay manual."""
    check("folder picker refuses POST",
          raw_call("POST", "/api/pick-folder") == "405")
    check("folder picker refuses a foreign host",
          raw_call("GET", "/api/pick-folder", host="evil.example") == "400")
    check("desktop shortcut refuses GET",
          raw_call("GET", "/api/desktop-shortcut") == "405")
    check("desktop shortcut refuses a foreign host",
          raw_call("POST", "/api/desktop-shortcut", host="evil.example",
                   body="{}", ctype="application/json") == "400")
    check("desktop shortcut requires a JSON body",
          raw_call("POST", "/api/desktop-shortcut", body="{}",
                   ctype="text/plain") == "415")


def flag_tests():
    """CLI flags, the config-directory override and --version, each against a
    short-lived server that shares nothing with the main instance."""
    src = (PROJECT / "server.js").read_text(encoding="utf-8")
    match = re.search(r"const VERSION = '([^']+)'", src)
    version = match.group(1) if match else ""
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="tb-flags-"))
    env = dict(os.environ)
    env.pop("PORT", None)
    env.pop("TODO_BASE_DIR", None)
    env["TASK_BOARD_CONFIG_DIR"] = str(tmp)
    procs = []
    try:
        out = subprocess.run(["node", "server.js", "--version"], cwd=PROJECT, env=env,
                             capture_output=True, text=True, timeout=30)
        check("--version prints the version and exits",
              out.returncode == 0 and out.stdout.strip() == version
              and version != "", (out.returncode, out.stdout, out.stderr))

        out = subprocess.run(["node", "server.js", "--nope"], cwd=PROJECT, env=env,
                             capture_output=True, text=True, timeout=30)
        check("an unknown flag is refused",
              out.returncode != 0 and "unknown flag" in out.stderr,
              (out.returncode, out.stderr))

        port = free_port()
        procs.append(subprocess.Popen(
            ["node", "server.js", "--port", str(port)], cwd=PROJECT, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        up = wait_listening(port)
        code, cfg = get_config_on(port) if up else (0, {})
        check("--port binds that port and reports it locked",
              up and code == 200 and cfg.get("port") == port
              and cfg.get("savedPort") == port and cfg.get("portLocked") is True
              and cfg.get("portFromEnv") is False, (up, code, cfg))
        check("config API reports the running version",
              cfg.get("version") == version, cfg)

        code, body = post_config_on(port, {"baseDir": str(tmp), "port": 65000})
        stored = {}
        cfg_file = tmp / "config.json"
        if cfg_file.exists():
            stored = json.loads(cfg_file.read_text(encoding="utf-8"))
        check("--port keeps the saved port out of config.json",
              code == 200 and "port" not in stored
              and json.loads(body).get("savedPort") == port
              and json.loads(body).get("portLocked") is True,
              (code, body, stored))

        dir_path = tmp / "projects"
        dir_path.mkdir()
        dir_port = free_port()
        procs.append(subprocess.Popen(
            ["node", "server.js", "--dir", str(dir_path), "--port", str(dir_port)],
            cwd=PROJECT, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        up = wait_listening(dir_port)
        code, cfg = get_config_on(dir_port) if up else (0, {})
        check("--dir sets the projects directory",
              up and code == 200 and cfg.get("baseDir") == str(dir_path), (up, code, cfg))

        cfg_port = free_port()
        cfg_file.write_text(json.dumps({"port": cfg_port}), encoding="utf-8")
        procs.append(subprocess.Popen(
            ["node", "server.js"], cwd=PROJECT, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        up = wait_listening(cfg_port)
        check("TASK_BOARD_CONFIG_DIR reads that config file",
              up and get_config_on(cfg_port)[1].get("port") == cfg_port, (up, cfg_port))
        cfg_file.unlink()

        lan_port = free_port()
        procs.append(subprocess.Popen(
            ["node", "server.js", "--lan", "--port", str(lan_port)], cwd=PROJECT, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        up = wait_listening(lan_port)
        code, cfg = get_config_on(lan_port) if up else (0, {})
        check("--lan turns LAN access on",
              up and code == 200 and cfg.get("lanAccess") is True, (up, code, cfg))

        log_dir = tmp / "log"
        log_dir.mkdir(exist_ok=True)
        stale = log_dir / "stale.log"
        stale.write_text("old line\n", encoding="utf-8")
        log_port = free_port()
        procs.append(subprocess.Popen(
            ["node", "server.js", "--log", "--port", str(log_port)], cwd=PROJECT, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
        up = wait_listening(log_port)
        time.sleep(0.5)
        texts = [p.read_text(encoding="utf-8", errors="replace")
                 for p in log_dir.glob("*.log")]
        check("--log writes the server address into a log file",
              up and any("http://localhost:%d/" % log_port in t for t in texts),
              (up, texts))
        check("--log keeps the log in the config directory",
              log_dir.is_dir(), str(log_dir))

        code, body = post_logs_clear(log_port)
        cleared = json.loads(body) if code == 200 else {}
        remaining = sorted(p.name for p in log_dir.glob("*.log"))
        check("clearing logs deletes the old files and keeps the active one",
              code == 200 and cleared.get("ok") is True and cleared.get("deleted") == 1
              and not stale.exists() and len(remaining) == 1,
              (code, body, remaining))
        check("clearing logs refuses GET", get_logs_clear(log_port)[0] == 405)
        check("clearing logs requires a JSON body",
              post_logs_clear(log_port, ctype="text/plain")[0] == 415)
        check("clearing logs refuses a foreign origin",
              post_logs_clear(log_port, origin="https://evil.example")[0] == 403)
    finally:
        for proc in procs:
            proc.terminate()
        for proc in procs:
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    flag_tests()
    # Use a unique project name for this test run
    project_name = "api-test-" + str(int(time.time() * 1000))[-6:]
    outside_dir = None
    link_path = None
    extra_dir = None
    restart_pid = None
    env = dict(os.environ, PORT=str(PORT))
    srv = subprocess.Popen(["node", "server.js"], cwd=PROJECT, env=env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.0)
    try:
        code, headers, body = raw_get("/")
        check("static pages carry the security headers",
              code == 200 and headers.get("X-Content-Type-Options") == "nosniff"
              and headers.get("X-Frame-Options") == "DENY"
              and "default-src 'self'" in (headers.get("Content-Security-Policy") or ""),
              (code, headers))
        etag = headers.get("ETag", "")
        check("static pages carry a quoted sha256 ETag",
              code == 200 and etag.startswith('"') and len(etag) == 66, (code, etag))
        code304, headers304, _ = raw_get("/", {"If-None-Match": etag})
        check("a matching If-None-Match answers 304 with the same ETag",
              code304 == 304 and headers304.get("ETag") == etag, (code304, headers304))
        code200, _, _ = raw_get("/", {"If-None-Match": '"stale-tag"'})
        check("a stale If-None-Match answers 200", code200 == 200, code200)
        code_api, headers_api, _ = raw_get("/api/config")
        check("API answers carry the security headers",
              code_api == 200 and headers_api.get("X-Content-Type-Options") == "nosniff"
              and headers_api.get("X-Frame-Options") == "DENY"
              and "default-src 'self'" in (headers_api.get("Content-Security-Policy") or ""),
              (code_api, headers_api))
        code_404, headers_404, _ = raw_get("/no-such-page")
        check("unknown paths carry the security headers too",
              code_404 == 404 and headers_404.get("X-Content-Type-Options") == "nosniff",
              (code_404, headers_404))

        code_m, headers_m, body_m = raw_get("/manifest.webmanifest")
        manifest = json.loads(body_m.decode("utf-8")) if code_m == 200 else {}
        check("PWA manifest is served with its own content type",
              code_m == 200 and manifest.get("name") == "Task Board"
              and manifest.get("display") == "standalone"
              and headers_m.get("Content-Type", "").startswith("application/manifest+json"),
              (code_m, headers_m, body_m[:200]))
        icons = manifest.get("icons") or []
        icons_ok = len(icons) == 2
        for icon in icons:
            code_i, headers_i, body_i = raw_get(icon.get("src", ""))
            if code_i != 200 or headers_i.get("Content-Type") != "image/png" or not body_i:
                icons_ok = False
        check("manifest icons are served as PNG", icons_ok, icons)
        code_s, body_s = get_raw("/api/state")
        state = json.loads(body_s) if code_s == 200 else {}
        check("state names the app and the version",
              state.get("app") == "task-board"
              and isinstance(state.get("version"), str) and state.get("version"),
              (code_s, body_s[:300]))
        code_c, body_c = get_raw("/api/config")
        check("state version matches the config version",
              code_c == 200 and json.loads(body_c).get("version") == state.get("version"),
              (code_c, body_c))

        code_t, _, _ = raw_get("/todo.css")
        check("static routes answer 200 for the stylesheet", code_t == 200, code_t)

        autostart_tests()
        native_dialog_tests()

        # 0. Create a test project via /api/projects
        code, body = get_raw("/api/projects")
        check("GET /api/projects works", code == 200, (code, body))
        projects = json.loads(body) if code == 200 else {"projects": []}
        check("global project exists by default",
              any(p["name"] == "global" for p in projects.get("projects", [])))
        # Create our test project
        req = urllib.request.Request(
            "http://localhost:%d/api/projects" % PORT,
            data=json.dumps({"name": project_name}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        created = json.loads(body) if code == 200 else {}
        check("POST /api/projects creates project",
              code == 200 and created.get("name") == project_name
              and "path" in created, (code, body))

        # 1. a newly created project has canonical sections, first mutation adds to it
        code, body = get_raw("/api/board?project=" + urllib.parse.quote(project_name))
        first = json.loads(body) if code == 200 else {}
        check("first read of a new project answers canonical board",
              code == 200 and first.get("exists") is True
              and len(first.get("sections", [])) == 4
              and all(s["name"] in ["Backlog", "In Progress", "Done", "Stash"] for s in first.get("sections", []))
              and all(len(s["tasks"]) == 0 for s in first.get("sections", [])),
              (code, body))
        code, body = post_raw(project_name, json.dumps(
            {"project": project_name, "action": "add",
             "section": "Backlog", "text": "First task"}))
        # Check TODO.md was updated
        todo_path = pathlib.Path(created.get("path", "")) / "TODO.md" if created.get("path") else None
        check("first mutation adds task to TODO.md",
              code == 200 and todo_path and todo_path.is_file()
              and "- First task" in todo_path.read_text(encoding="utf-8"),
              (code, body))

        # Creating an existing project is idempotent: same name returns 200
        # and must not overwrite the board the user already has.
        before = todo_path.read_text(encoding="utf-8")
        req = urllib.request.Request(
            "http://localhost:%d/api/projects" % PORT,
            data=json.dumps({"name": project_name}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        check("repeat project creation returns 200",
              code == 200, (code, body))
        check("repeat creation keeps existing TODO.md",
              todo_path.read_text(encoding="utf-8") == before)

        # 2. the 409 branch that answers the client: a stale rev gets the
        #    current board back and never touches the file
        code, body = post_raw(project_name, json.dumps(
            {"project": project_name, "rev": "stale-rev", "action": "add",
             "section": "Backlog", "text": "Must not appear"}))
        stale = json.loads(body) if code == 409 else {}
        check("stale rev refused with 409 and the current board",
              code == 409 and stale.get("error") == "stale board"
              and stale.get("board", {}).get("rev"),
              (code, body))
        check("stale rev leaves the file untouched",
              "Must not appear" not in todo_path.read_text(encoding="utf-8"))

        # 3. unparseable JSON is a 400, not a crash
        code, body = post_raw(project_name, '{"action":',
                              ctype="application/json")
        check("malformed JSON body refused with 400",
              code == 400 and body.strip() == '{"error":"invalid JSON body"}',
              (code, body))

        # 4. CSRF guards: a foreign Origin and a non-JSON content type are
        #    refused before the router; a well-formed local request passes
        #    the guards and reaches it (unknown action -> 400)
        check("cross-origin POST refused with 403",
              post_raw(project_name, '{"action":"nope"}',
                       origin="https://evil.example")[0] == 403)
        # the same rule on reads with effects or path access: a foreign page
        # must not open an SSE stream (watcher + slot), walk folders or pull
        # a board by URL
        check("cross-origin SSE refused with 403",
              get_raw("/events?project=" + urllib.parse.quote(project_name),
                      origin="https://evil.example")[0] == 403)
        # A dropped SSE socket must not take the server down on the next push
        stream = open_sse(project_name)
        check("local SSE stream opens", stream is not None)
        if stream is not None:
            time.sleep(0.1)
            stream.close()
            time.sleep(0.2)
        code, body = post_raw(project_name, json.dumps(
            {"project": project_name, "action": "add",
             "section": "Backlog", "text": "After SSE drop"}))
        check("server alive after dropped SSE client", code == 200, (code, body))
        check("dropped SSE slot released",
              json.loads(get_raw("/api/state")[1]).get("sse") == 0)
        check("cross-origin board read refused with 403",
              get_raw("/api/board?project=" + urllib.parse.quote(project_name),
                      origin="https://evil.example")[0] == 403)
        check("cross-origin projects list refused with 403",
              get_raw("/api/projects",
                      origin="https://evil.example")[0] == 403)
        check("non-JSON content type refused with 415",
              post_raw(project_name, '{"action":"nope"}',
                       ctype="text/plain")[0] == 415)
        check("well-formed local POST passes the CSRF guards",
              post_raw(project_name, json.dumps(
                  {"project": project_name, "action": "nope"}))[0] == 400)
        # a body over the limit is refused with 413, and the response still
        # reaches the client (the socket is not cut first)
        check("oversized body refused with 413",
              post_raw(project_name, '{"x": "' + "y" * 1100000 + '"}')[0] == 413)

        # 5. Host must be loopback: a rebound domain cannot read anything
        #    through the API
        check("foreign Host header refused with 400",
              probe_host("evil.example") == "400")
        check("loopback Host header accepted",
              probe_host("localhost:%d" % PORT) == "200")

        # 6. project validation wording is part of the API contract
        code, body = get_raw("/api/board?project=nonexistent-project-xyz")
        check("missing project answers project not found",
              code == 400 and "not found" in body.lower(),
              (code, body))
        code, body = get_raw("/api/board?project=global")
        check("global project works", code == 200, (code, body))
        # Test reserved name
        req = urllib.request.Request(
            "http://localhost:%d/api/projects" % PORT,
            data=json.dumps({"name": "global"}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        check("reserved name 'global' refused with 400",
              code == 400 and "reserved" in body.lower(), (code, body))
        # A case variant resolves to the same folder on Windows: must be refused too
        req = urllib.request.Request(
            "http://localhost:%d/api/projects" % PORT,
            data=json.dumps({"name": "GLOBAL"}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        check("reserved name 'GLOBAL' refused with 400",
              code == 400 and "reserved" in body.lower(), (code, body))
        code, body = delete_project("Global")
        check("global cannot be deleted through a case variant",
              code == 400 and "global" in body.lower(), (code, body))
        check("global board survives the case-variant delete",
              get_raw("/api/board?project=global")[0] == 200)
        # Test invalid name
        req = urllib.request.Request(
            "http://localhost:%d/api/projects" % PORT,
            data=json.dumps({"name": "bad@name"}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        check("invalid project name refused with 400",
              code == 400 and "invalid" in body.lower(), (code, body))
        for hostile in ("..", "../global", "a/b", "..\\global"):
            q = urllib.parse.quote(hostile, safe="")
            c, b = get_raw("/api/board?project=" + q)
            check("hostile project name refused on board read: " + hostile,
                  c == 400, (c, b))
            c, b = post_raw(project_name, json.dumps(
                {"project": hostile, "action": "add",
                 "section": "Backlog", "text": "x"}))
            check("hostile project name refused on board write: " + hostile,
                  c == 400, (c, b))

        # 7. a newline inside a section name would split the file into
        #    headings the caller never named: refused, file untouched
        before = todo_path.read_text(encoding="utf-8")
        code, body = post_raw(project_name, json.dumps(
            {"project": project_name, "action": "add",
             "section": "X\n## Injected", "text": "Sneaky task"}))
        check("add with newline in section name refused with 400",
              code == 400, (code, body))
        after = todo_path.read_text(encoding="utf-8")
        check("newline section name leaves the file untouched",
              "## Injected" not in after and "Sneaky task" not in after
              and after == before, after)
        code, body = post_raw(project_name, json.dumps(
            {"project": project_name, "action": "move",
             "from": {"section": "Backlog", "index": 0},
             "to": {"section": "Y\n## Smuggled", "index": 0}}))
        check("move into newline section name refused with 400",
              code == 400, (code, body))

        # 8. every refusal is visible where operators look: /api/state keeps
        #    the recent refusals instead of hiding them (kinds: http, stall,
        #    watch — the last 20 entries)
        st = json.loads(get_raw("/api/state")[1])
        kinds = [(e.get("kind"), e.get("detail", ""))
                 for e in st.get("errors", [])]
        check("refusals recorded on /api/state",
              any(k == "http" for k, _ in kinds),
              kinds[-5:])

        # a client that trips the body limit and keeps trickling bytes holds
        # the connection open (an idle one would be reaped by keep-alive
        # first) until the stall timer cuts it — the cut must be recorded too
        s = socket.create_connection(("127.0.0.1", PORT), timeout=30)
        try:
            head = ("POST /api/board HTTP/1.1\r\nHost: localhost:%d\r\n"
                    "Content-Type: application/json\r\n"
                    "Content-Length: 2000000\r\n\r\n" % PORT)
            s.sendall(head.encode("ascii") + b'{"x": "' + b"y" * 1050000)
            s.settimeout(0.4)
            cut = False
            until = time.time() + 13
            while time.time() < until:
                try:
                    if not s.recv(4096):
                        cut = True
                        break
                except socket.timeout:
                    # stay busy so keep-alive cannot close first: only the
                    # stall timer may end this connection
                    s.sendall(b".")
                except OSError:
                    cut = True
                    break
            check("trickling client is cut by the stall timer", cut, "still open")
        finally:
            s.close()
        st = json.loads(get_raw("/api/state")[1])
        check("stall cut recorded on /api/state",
              any(e.get("kind") == "stall" for e in st.get("errors", [])),
              st.get("errors", [])[-3:])

        # A junction/symlink project must never resolve outside the base dir
        base = pathlib.Path.home() / "agent-task-board"
        outside_dir = pathlib.Path(tempfile.mkdtemp(prefix="tb-outside-"))
        (outside_dir / "TODO.md").write_text("outside marker", encoding="utf-8")
        link_name = "link-test-" + str(int(time.time() * 1000))[-6:]
        link_path = base / link_name
        made = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link_path), str(outside_dir)],
            capture_output=True, text=True).returncode == 0
        if made:
            projects = json.loads(get_raw("/api/projects")[1]).get("projects", [])
            check("symlink project not listed",
                  all(p["name"] != link_name for p in projects))
            check("symlink project read refused",
                  get_raw("/api/board?project=" + link_name)[0] == 400)
            check("symlink project delete refused",
                  delete_project(link_name)[0] == 400)
            check("outside project file survives",
                  (outside_dir / "TODO.md").read_text(encoding="utf-8") ==
                  "outside marker")
        else:
            print("SKIP symlink test (junction creation unavailable)")

        # Cyrillic project names: create, read and delete must use the exact
        # same name — stripping non-ASCII used to turn "тест" into an empty
        # or truncated folder path, so delete answered "project not found".
        ru_name = "тест-" + str(int(time.time() * 1000))[-6:]
        def project_request(method, payload=None):
            req = urllib.request.Request(
                "http://localhost:%d/api/projects" % PORT,
                data=json.dumps(payload).encode("utf-8") if payload is not None else None,
                headers={"Content-Type": "application/json"}, method=method)
            try:
                with urllib.request.urlopen(req, timeout=5) as r:
                    return r.status, r.read().decode("utf-8")
            except urllib.error.HTTPError as e:
                return e.code, e.read().decode("utf-8")

        code, body = project_request("POST", {"name": ru_name})
        check("Cyrillic project created", code == 200
              and json.loads(body).get("name") == ru_name, (code, body))
        code, body = get_raw("/api/board?project=" + urllib.parse.quote(ru_name))
        check("Cyrillic project board reads", code == 200
              and json.loads(body).get("exists") is True, (code, body))
        code, body = project_request("DELETE", {"name": ru_name})
        check("Cyrillic project deleted", code == 200
              and json.loads(body).get("deleted") is True, (code, body))
        check("Cyrillic project folder gone",
              not (pathlib.Path.home() / "agent-task-board" / ru_name).exists())

        # Hidden/system folders should not appear in projects list
        hidden_dir = base / ".git"
        hidden_dir.mkdir(exist_ok=True)
        (hidden_dir / "config").write_text("dummy", encoding="utf-8")
        code, body = get_raw("/api/projects")
        check("hidden folder .git not in projects list",
              code == 200 and all(p["name"] != ".git" for p in json.loads(body).get("projects", [])))
        import shutil
        shutil.rmtree(hidden_dir, ignore_errors=True)

        # Delete must handle a folder with extra files and nested directories
        extra_name = "extra-test-" + str(int(time.time() * 1000))[-6:]
        code, body = project_request("POST", {"name": extra_name})
        extra_dir = base / extra_name
        extra_dir.mkdir(exist_ok=True)
        (extra_dir / "notes.txt").write_text("note", encoding="utf-8")
        (extra_dir / "nested").mkdir()
        (extra_dir / "nested" / "deep.txt").write_text("deep", encoding="utf-8")
        code, body = project_request("DELETE", {"name": extra_name})
        check("project with nested files deleted", code == 200
              and json.loads(body).get("deleted") is True, (code, body))
        check("project folder with nested files gone", not extra_dir.exists())

        # 9. Base directory settings: GET returns the resolved base, POST
        #    validates and persists it (user-local config), refuses bad input.
        #    The user's config is saved and restored: a test run must not wipe
        #    the real settings.
        cfg_path = pathlib.Path.home() / ".task-board" / "config.json"
        saved_cfg = cfg_path.read_text(encoding="utf-8") if cfg_path.exists() else None
        cfg_dir = pathlib.Path(tempfile.mkdtemp(prefix="tb-cfg-"))
        (cfg_dir / "TODO.md").write_text(
            "# Tasks\n\n## Backlog\n\n## In Progress\n\n## Done\n\n## Stash\n",
            encoding="utf-8")
        code, body = get_raw("/api/config")
        check("GET /api/config returns 200 with baseDir",
              code == 200 and isinstance(json.loads(body).get("baseDir"), str)
              and json.loads(body).get("baseDir") != "", (code, body))
        check("GET /api/config reports lanAccess and lanUrls",
              code == 200 and isinstance(json.loads(body).get("lanAccess"), bool)
              and isinstance(json.loads(body).get("lanUrls"), list), (code, body))
        code, body = post_config(json.dumps({"baseDir": str(cfg_dir)}))
        check("POST /api/config with valid dir saves",
              code == 200 and json.loads(body).get("baseDir") == str(cfg_dir)
              and json.loads(body).get("restartRequired") is True, (code, body))
        check("POST /api/config with empty baseDir refused",
              post_config(json.dumps({"baseDir": ""}))[0] == 400)
        check("POST /api/config with missing dir refused",
              post_config(json.dumps(
                  {"baseDir": str(cfg_dir / "no-such-dir")}))[0] == 400)
        check("POST /api/config with file as dir refused",
              post_config(json.dumps({"baseDir": __file__}))[0] == 400)
        check("POST /api/config with non-boolean lanAccess refused",
              post_config(json.dumps(
                  {"baseDir": str(cfg_dir), "lanAccess": "yes"}))[0] == 400)
        check("POST /api/config cross-origin refused",
              post_config(json.dumps({"baseDir": str(cfg_dir)}),
                      origin="https://evil.example")[0] == 403)

        # restore: put the user's settings back exactly as they were
        try:
            if saved_cfg is None:
                os.remove(cfg_path)
            else:
                cfg_path.write_text(saved_cfg, encoding="utf-8")
        except OSError:
            pass

        shutil.rmtree(cfg_dir, ignore_errors=True)

        # 10. Restart endpoint: guarded like other mutations, then actually
        #     replaces the process and reports a new bootId.
        check("GET /api/restart refused with 405",
              get_raw("/api/restart")[0] == 405)
        check("POST /api/restart cross-origin refused",
              post_restart(origin="https://evil.example")[0] == 403)
        check("POST /api/restart non-JSON refused",
              post_restart(ctype="text/plain")[0] == 415)
        code, body = get_raw("/api/config")
        old_boot = json.loads(body).get("bootId") if code == 200 else None
        check("GET /api/config exposes bootId", bool(old_boot), (code, body))
        code, body = post_restart()
        restarted = json.loads(body) if code == 200 else {}
        restart_pid = restarted.get("pid")
        check("POST /api/restart answers restarting and a pid",
              code == 200 and restarted.get("restarting") is True
              and isinstance(restart_pid, int), (code, body))
        try:
            srv.wait(timeout=10)
        except subprocess.TimeoutExpired:
            pass
        check("old server exits after restart", srv.poll() is not None)
        fresh = wait_for_boot(old_boot) if old_boot else None
        check("restarted server comes back with a new bootId",
              fresh is not None, fresh)

        print("\n%d/%d passed" % (passed, passed + failed))
        return 1 if failed else 0
    finally:
        if restart_pid:
            try:
                os.kill(restart_pid, signal.SIGTERM)
            except OSError:
                pass
            time.sleep(0.5)
        srv.terminate()
        if link_path is not None:
            subprocess.run(["cmd", "/c", "rmdir", str(link_path)],
                           capture_output=True)
        if outside_dir is not None:
            shutil.rmtree(outside_dir, ignore_errors=True)
        if extra_dir is not None:
            shutil.rmtree(extra_dir, ignore_errors=True)
        # Cleanup test project dir
        base = pathlib.Path.home() / "agent-task-board"
        test_dir = base / project_name
        shutil.rmtree(test_dir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())