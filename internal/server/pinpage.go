// Package server — the PIN entry page shown to LAN clients without a session.

package server

import (
	"io"
	"net/http"
	"strings"
)

// pinPage is byte-for-byte the page the original serves from server.js.
const pinPage = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Task Board — PIN</title>
<style>
  :root { --bg:#0f1115; --panel:#171a21; --border:#2a2f3a; --text:#e6e9ef;
          --muted:#8b93a3; --accent:#4f8cff; --high:#ff6b6b; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center;
         justify-content:center; background:var(--bg); color:var(--text);
         font:14px/1.45 "Segoe UI", system-ui, -apple-ui, sans-serif; }
  main { width:320px; padding:24px; background:var(--panel);
         border:1px solid var(--border); border-radius:10px; }
  h1 { margin:0 0 6px; font-size:18px; }
  p { margin:0 0 16px; color:var(--muted); font-size:13px; }
  input { width:100%; padding:10px 12px; background:var(--bg);
          border:1px solid var(--border); border-radius:6px; color:var(--text);
          font:16px/1 inherit; letter-spacing:6px; text-align:center; }
  input:focus { outline:none; border-color:var(--accent); }
  button { width:100%; margin-top:12px; padding:10px 14px; border:0;
           border-radius:6px; background:var(--accent); color:#fff;
           font:inherit; font-weight:600; cursor:pointer; }
  button:hover { filter:brightness(1.1); }
  #err { margin:12px 0 0; color:var(--high); font-size:12px; }
  #err[hidden] { display:none; }
</style>
</head>
<body>
<main>
  <h1>Task Board</h1>
  <p>Enter the 4-digit PIN set on the server.</p>
  <form id="form">
    <input id="pin" type="password" inputmode="numeric" pattern="[0-9]{4}"
           maxlength="4" autocomplete="off" autofocus aria-label="PIN code">
    <button type="submit">Open board</button>
  </form>
  <p id="err" role="alert" hidden></p>
</main>
<script>
  var form = document.getElementById('form');
  var input = document.getElementById('pin');
  var err = document.getElementById('err');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    err.hidden = true;
    fetch('/api/pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: input.value.trim() })
    }).then(function (r) {
      if (r.ok) { location.reload(); return null; }
      return r.json().catch(function () { return {}; });
    }).then(function (data) {
      if (!data) return;
      err.textContent = data.error || 'Wrong PIN';
      err.hidden = false;
      input.select();
    }).catch(function () {
      err.textContent = 'Cannot reach the server';
      err.hidden = false;
    });
  });
</script>
</body>
</html>`

func servePinPage(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(200)
	_, _ = io.WriteString(w, pinPage)
}

// pinMiddleware enforces the PIN gate before routing, matching the original:
// only the PIN endpoint is public; a LAN client without a session gets the PIN
// page, the favicon, or a 401.
func pinMiddleware(gate *pinGate, s *startup, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := assertLocalHost(r, s.port); err != nil {
			respondWithError(w, r, err)
			return
		}
		// The PIN entry endpoint is the only unguarded door.
		if r.URL.Path == "/api/pin" {
			next.ServeHTTP(w, r)
			return
		}
		hasSession := gate.hasSession(r.Header.Get("Cookie"))
		if !gate.required(remoteAddr(r), hasSession) {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet &&
			(r.URL.Path == "/" || r.URL.Path == "/index.html") {
			servePinPage(w)
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/favicon.svg" {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/") {
			respondWithError(w, r, &httpError{401, "PIN required"})
			return
		}
		if r.URL.Path == "/events" {
			respondWithError(w, r, &httpError{401, "PIN required"})
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(401)
		_, _ = io.WriteString(w, "PIN required")
	})
}
