# LAN access tests: the server must stay loopback-only by default, open the
# board only after the settings toggle is saved, and keep the DNS-rebinding
# Host guard and the cross-origin guard in both modes.
# Self-contained: temp home + temp projects directory, server on PORT 3013.
# Run: python test/lan.py
import ipaddress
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
import urllib.request
from urllib.parse import urlparse

PROJECT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from server_binary import build_binary

GO_BINARY = build_binary()
PORT = 3013

passed = failed = skipped = 0


def check(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("PASS " + name)
    else:
        failed += 1
        print("FAIL " + name + ((" | " + str(detail)) if detail else ""))


def skip(name, why):
    global skipped
    skipped += 1
    print("SKIP " + name + " | " + why)


def lan_ip():
    """This machine's outbound IPv4 address, without sending a packet."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


PRIVATE_NETWORKS = [
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
]


def is_rfc1918(addr):
    """IPv4-only mirror of Go's net.IP.IsPrivate(): True for RFC 1918 addresses."""
    return any(ipaddress.ip_address(addr) in net for net in PRIVATE_NETWORKS)


def request(path, method="GET", payload=None, origin=None, timeout=5):
    headers = {}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    if origin:
        headers["Origin"] = origin
    req = urllib.request.Request(
        "http://127.0.0.1:%d%s" % (PORT, path),
        data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")
    except OSError:
        return 0, ""


def probe_host(host_header, path="/"):
    """Send a raw HTTP request with an arbitrary Host header."""
    with socket.create_connection(("127.0.0.1", PORT), timeout=5) as s:
        s.sendall(("GET %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n"
                   % (path, host_header)).encode("ascii"))
        head = s.recv(128).decode("ascii", "replace")
    return head.split(" ")[1] if head.startswith("HTTP/") else "?"


def wait_ready(timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        code, _ = request("/api/config", timeout=1)
        if code == 200:
            return True
        time.sleep(0.2)
    return False


def write_config(path, base_dir, lan_access):
    path.write_text(json.dumps(
        {"baseDir": str(base_dir), "lanAccess": lan_access}, indent=2),
        encoding="utf-8")


def start_server(home):
    env = dict(os.environ,
               PORT=str(PORT),
               USERPROFILE=str(home),
               HOME=str(home),
               TODO_BASE_DIR=str(BASE))
    srv = subprocess.Popen([str(GO_BINARY), "serve"], cwd=PROJECT, env=env,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not wait_ready():
        srv.terminate()
        raise SystemExit("server did not start on port %d" % PORT)
    return srv


home = pathlib.Path(tempfile.mkdtemp(prefix="tb-lan-home-"))
BASE = pathlib.Path(tempfile.mkdtemp(prefix="tb-lan-base-"))
cfg_dir = home / ".task-board"
cfg_dir.mkdir()
cfg_file = cfg_dir / "config.json"

ip = lan_ip()
hostname = socket.gethostname()

write_config(cfg_file, BASE, False)
srv = start_server(home)
try:
    # 1. Default: loopback only
    code, body = request("/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("GET /api/config reports lanAccess off by default",
          code == 200 and cfg.get("lanAccess") is False, (code, body))
    check("GET /api/config lists candidate LAN addresses",
          code == 200 and isinstance(cfg.get("lanUrls"), list), (code, body))
    check("loopback Host still accepted",
          probe_host("localhost:%d" % PORT) == "200")
    check("foreign Host refused while LAN access is off",
          probe_host("evil.example:%d" % PORT) == "400")
    if ip:
        check("LAN address refused while LAN access is off",
              probe_host("%s:%d" % (ip, PORT)) == "400")
        check("machine name refused while LAN access is off",
              probe_host("%s:%d" % (hostname, PORT)) == "400")
    else:
        skip("LAN address refused while LAN access is off", "no LAN IPv4")

    # 2. Saving the toggle persists it in the user config
    code, body = request("/api/config", method="POST",
                         payload={"baseDir": str(BASE), "lanAccess": "yes"})
    check("non-boolean lanAccess refused with 400", code == 400, (code, body))
    code, body = request("/api/config", method="POST",
                         payload={"baseDir": str(BASE), "lanAccess": True})
    saved = json.loads(body) if code == 200 else {}
    check("POST /api/config saves lanAccess",
          code == 200 and saved.get("lanAccess") is True
          and saved.get("restartRequired") is True, (code, body))
    stored = json.loads(cfg_file.read_text(encoding="utf-8"))
    check("lanAccess is written to config.json", stored.get("lanAccess") is True,
          stored)
finally:
    srv.terminate()
    try:
        srv.wait(timeout=10)
    except subprocess.TimeoutExpired:
        srv.kill()

# 3. Restart with the toggle on
srv = start_server(home)
try:
    code, body = request("/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("GET /api/config reports lanAccess on after restart",
          code == 200 and cfg.get("lanAccess") is True, (code, body))
    check("foreign Host still refused with LAN access on",
          probe_host("evil.example:%d" % PORT) == "400")
    check("loopback Host accepted with LAN access on",
          probe_host("localhost:%d" % PORT) == "200")
    if ip:
        check("LAN address accepted with LAN access on",
              probe_host("%s:%d" % (ip, PORT)) == "200")
        check("machine name accepted with LAN access on",
              probe_host("%s:%d" % (hostname, PORT)) == "200")
        if is_rfc1918(ip):
            check("LAN address is listed in /api/config",
                  any(urlparse(u).hostname == ip
                      for u in cfg.get("lanUrls", [])), cfg)
        else:
            skip("LAN address is listed in /api/config",
                 "outbound IP %s is not RFC1918, filtered from lanUrls" % ip)
    else:
        skip("LAN address accepted with LAN access on", "no LAN IPv4")

    # 4. Cross-origin guard follows the same name list
    code, body = request("/api/projects", method="POST", payload={"name": "lan-test"})
    check("test project created", code == 200, (code, body))
    if ip:
        code, body = request("/api/board", method="POST",
                             origin="http://%s:%d" % (ip, PORT),
                             payload={"project": "lan-test", "action": "add",
                                      "section": "Backlog", "text": "from LAN"})
        check("same-origin LAN page may change the board", code == 200, (code, body))
    code, body = request("/api/board", method="POST",
                         origin="https://evil.example",
                         payload={"project": "lan-test", "action": "add",
                                  "section": "Backlog", "text": "from web"})
    check("foreign Origin still refused with LAN access on", code == 403, (code, body))
finally:
    srv.terminate()
    try:
        srv.wait(timeout=10)
    except subprocess.TimeoutExpired:
        srv.kill()

# 5. Saving the toggle off, then saving without lanAccess (the restart
# button saves from the System tab, which has no LAN field), must keep
# the saved off value instead of reverting to the running on value.
srv = start_server(home)
try:
    code, body = request("/api/config", method="POST",
                         payload={"baseDir": str(BASE), "lanAccess": False})
    saved = json.loads(body) if code == 200 else {}
    check("POST /api/config saves lanAccess off",
          code == 200 and saved.get("lanAccess") is False
          and saved.get("restartRequired") is True, (code, body))
    code, body = request("/api/config", method="POST",
                         payload={"baseDir": str(BASE)})
    saved = json.loads(body) if code == 200 else {}
    check("save without lanAccess keeps the saved off value",
          code == 200 and saved.get("lanAccess") is False
          and saved.get("restartRequired") is True, (code, body))
    stored = json.loads(cfg_file.read_text(encoding="utf-8"))
    check("lanAccess stays off in config.json after the second save",
          stored.get("lanAccess") is False, stored)
finally:
    srv.terminate()
    try:
        srv.wait(timeout=10)
    except subprocess.TimeoutExpired:
        srv.kill()

# 6. Restart with the toggle off
srv = start_server(home)
try:
    code, body = request("/api/config")
    cfg = json.loads(body) if code == 200 else {}
    check("GET /api/config reports lanAccess off after restart",
          code == 200 and cfg.get("lanAccess") is False, (code, body))
    check("loopback Host accepted with LAN access off after restart",
          probe_host("localhost:%d" % PORT) == "200")
    if ip:
        check("LAN address refused with LAN access off after restart",
              probe_host("%s:%d" % (ip, PORT)) == "400")
    else:
        skip("LAN address refused with LAN access off after restart", "no LAN IPv4")
finally:
    srv.terminate()
    try:
        srv.wait(timeout=10)
    except subprocess.TimeoutExpired:
        srv.kill()

shutil.rmtree(home, ignore_errors=True)
shutil.rmtree(BASE, ignore_errors=True)

print("\n%d/%d passed, %d skipped" % (passed, passed + failed, skipped))
raise SystemExit(1 if failed else 0)
