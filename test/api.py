# API contract tests without a browser: request guards, Host/Origin rules,
# folder validation messages, input validation and the 409 branch — straight
# over HTTP. Browser flows live in e2e.py.
# Self-contained: starts its own server instance on PORT 3012.
# Run: python test/api.py
import json
import os
import pathlib
import shutil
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

passed = failed = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS " + name)
    else:
        failed += 1
        print("FAIL " + name + ((" | " + str(detail)) if detail else ""))


def post_raw(folder, payload, origin=None, ctype="application/json"):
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
        # the connection died before any response: never a valid status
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


def probe_host(host_header, path="/"):
    """Send a raw HTTP request with an arbitrary Host header (to forge a
    rebound domain) and return the response status as a string."""
    with socket.create_connection(("127.0.0.1", PORT), timeout=5) as s:
        s.sendall(("GET %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n"
                   % (path, host_header)).encode("ascii"))
        head = s.recv(128).decode("ascii", "replace")
    return head.split(" ")[1] if head.startswith("HTTP/") else "?"


def main():
    folder = pathlib.Path(tempfile.mkdtemp(prefix="task-board-api-"))
    env = dict(os.environ, PORT=str(PORT))
    srv = subprocess.Popen(["node", "server.js"], cwd=PROJECT, env=env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1.0)
    try:
        # 1. a project without TODO.md answers an empty board, and the first
        #    mutation creates the file with the canonical sections
        code, body = get_raw("/api/board?folder="
                             + urllib.parse.quote(str(folder)))
        first = json.loads(body) if code == 200 else {}
        check("first read of a new project answers an empty board",
              code == 200 and first.get("exists") is False
              and first.get("sections") == [],
              (code, body))
        code, body = post_raw(folder, json.dumps(
            {"folder": str(folder), "action": "add",
             "section": "Backlog", "text": "First task"}))
        created = folder / "TODO.md"
        check("first mutation creates TODO.md",
              code == 200 and created.is_file()
              and "- First task" in created.read_text(encoding="utf-8"),
              (code, body))

        # 2. the 409 branch that answers the client: a stale rev gets the
        #    current board back and never touches the file
        code, body = post_raw(folder, json.dumps(
            {"folder": str(folder), "rev": "stale-rev", "action": "add",
             "section": "Backlog", "text": "Must not appear"}))
        stale = json.loads(body) if code == 409 else {}
        check("stale rev refused with 409 and the current board",
              code == 409 and stale.get("error") == "stale board"
              and stale.get("board", {}).get("rev"),
              (code, body))
        check("stale rev leaves the file untouched",
              "Must not appear" not in created.read_text(encoding="utf-8"))

        # 3. unparseable JSON is a 400, not a crash
        code, body = post_raw(folder, '{"action":',
                              ctype="application/json")
        check("malformed JSON body refused with 400",
              code == 400 and body.strip() == '{"error":"invalid JSON body"}',
              (code, body))

        # 4. a UNC path makes Windows open an outbound SMB connection on the
        #    first fs call (NTLM leak) — refused before the fs is touched
        unc = "\\\\host\\share"
        code, body = get_raw("/api/board?folder="
                             + urllib.parse.quote(unc))
        check("UNC folder refused with 400 on read",
              code == 400 and body.strip()
              == '{"error":"remote network paths are not allowed"}',
              (code, body))
        code, body = post_raw(folder, json.dumps(
            {"folder": unc, "action": "add",
             "section": "Backlog", "text": "x"}))
        check("UNC folder refused with 400 on mutation",
              code == 400 and body.strip()
              == '{"error":"remote network paths are not allowed"}',
              (code, body))

        # 5. CSRF guards: a foreign Origin and a non-JSON content type are
        #    refused before the router; a well-formed local request passes
        #    the guards and reaches it (unknown action -> 400)
        check("cross-origin POST refused with 403",
              post_raw(folder, '{"action":"nope"}',
                       origin="https://evil.example")[0] == 403)
        # the same rule on reads with effects or path access: a foreign page
        # must not open an SSE stream (watcher + slot), walk folders or pull
        # a board by URL
        check("cross-origin SSE refused with 403",
              get_raw("/events?folder=" + urllib.parse.quote(str(folder)),
                      origin="https://evil.example")[0] == 403)
        check("cross-origin board read refused with 403",
              get_raw("/api/board?folder=" + urllib.parse.quote(str(folder)),
                      origin="https://evil.example")[0] == 403)
        check("cross-origin folder list refused with 403",
              get_raw("/api/folders?path=" + urllib.parse.quote(str(folder)),
                      origin="https://evil.example")[0] == 403)
        check("non-JSON content type refused with 415",
              post_raw(folder, '{"action":"nope"}',
                       ctype="text/plain")[0] == 415)
        check("well-formed local POST passes the CSRF guards",
              post_raw(folder, json.dumps(
                  {"folder": str(folder), "action": "nope"}))[0] == 400)
        # a body over the limit is refused with 413, and the response still
        # reaches the client (the socket is not cut first)
        check("oversized body refused with 413",
              post_raw(folder, '{"x": "' + "y" * 1100000 + '"}')[0] == 413)

        # 6. Host must be loopback: a rebound domain cannot read anything
        #    through the API
        check("foreign Host header refused with 400",
              probe_host("evil.example") == "400")
        check("loopback Host header accepted",
              probe_host("localhost:%d" % PORT) == "200")

        # 7. folder validation wording is part of the API contract: the
        #    shared directory check keeps each route's own messages
        missing = str(folder / "no-such-folder")
        code, body = get_raw("/api/board?folder="
                             + urllib.parse.quote(missing))
        check("missing folder answers folder not found",
              code == 400 and body.strip() == '{"error":"folder not found"}',
              (code, body))
        code, body = get_raw("/api/board?folder="
                             + urllib.parse.quote(str(folder / "TODO.md")))
        check("file as folder answers not a folder",
              code == 400 and body.strip() == '{"error":"not a folder"}',
              (code, body))
        req = urllib.request.Request(
            "http://localhost:%d/api/folders" % PORT,
            data=json.dumps({"parent": missing, "name": "new"}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        check("missing parent answers parent folder not found",
              code == 400 and body.strip()
              == '{"error":"parent folder not found"}',
              (code, body))
        req = urllib.request.Request(
            "http://localhost:%d/api/folders" % PORT,
            data=json.dumps({"parent": str(folder / "TODO.md"),
                             "name": "new"}).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                code, body = r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read().decode("utf-8")
        check("file as parent answers parent is not a folder",
              code == 400 and body.strip()
              == '{"error":"parent is not a folder"}',
              (code, body))

        # 8. a newline inside a section name would split the file into
        #    headings the caller never named: refused, file untouched
        before = created.read_text(encoding="utf-8")
        code, body = post_raw(folder, json.dumps(
            {"folder": str(folder), "action": "add",
             "section": "X\n## Injected", "text": "Sneaky task"}))
        check("add with newline in section name refused with 400",
              code == 400, (code, body))
        after = created.read_text(encoding="utf-8")
        check("newline section name leaves the file untouched",
              "## Injected" not in after and "Sneaky task" not in after
              and after == before, after)
        code, body = post_raw(folder, json.dumps(
            {"folder": str(folder), "action": "move",
             "from": {"section": "Backlog", "index": 0},
             "to": {"section": "Y\n## Smuggled", "index": 0}}))
        check("move into newline section name refused with 400",
              code == 400, (code, body))

        # 9. every refusal is visible where operators look: /api/state keeps
        #    the recent refusals instead of hiding them (kinds: http, stall,
        #    watch — the last 20 entries)
        st = json.loads(get_raw("/api/state")[1])
        kinds = [(e.get("kind"), e.get("detail", ""))
                 for e in st.get("errors", [])]
        check("refusals recorded on /api/state",
              any(k == "http" and d.startswith("409") for k, d in kinds)
              and any(k == "http" and d.startswith("413") for k, d in kinds),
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

        print("\n%d/%d passed" % (passed, passed + failed))
        return 1 if failed else 0
    finally:
        srv.terminate()
        shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
