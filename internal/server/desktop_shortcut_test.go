package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// stubShortcutCreator replaces the real creator and restores it after the
// test, so tests never write to the developer's desktop.
func stubShortcutCreator(t *testing.T, path string) *string {
	t.Helper()
	orig := createDesktopShortcut
	t.Cleanup(func() { createDesktopShortcut = orig })
	gotURL := ""
	createDesktopShortcut = func(url string) (string, error) {
		gotURL = url
		return path, nil
	}
	return &gotURL
}

func shortcutRequest(method, remoteAddr string) *http.Request {
	req := httptest.NewRequest(method, "http://127.0.0.1:3000/api/desktop-shortcut", strings.NewReader("{}"))
	req.RemoteAddr = remoteAddr
	req.Header.Set("Content-Type", "application/json")
	return req
}

// A loopback POST creates the shortcut for the board address the client
// used to reach this server.
func TestDesktopShortcutCreatesForLoopback(t *testing.T) {
	gotURL := stubShortcutCreator(t, `C:\Users\test\Desktop\Task Board.lnk`)
	s := &startup{port: 3000}
	rec := httptest.NewRecorder()

	makeDesktopShortcutHandler(s).ServeHTTP(rec, shortcutRequest(http.MethodPost, "127.0.0.1:51234"))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, http.StatusOK, rec.Body.String())
	}
	if *gotURL != "http://127.0.0.1:3000/" {
		t.Errorf("creator url = %q, want %q", *gotURL, "http://127.0.0.1:3000/")
	}
	if !strings.Contains(rec.Body.String(), `"ok":true`) {
		t.Errorf("body = %s, want ok:true", rec.Body.String())
	}
}

// The shortcut lands on the server machine's desktop, so a remote client
// must be refused before the creator runs.
func TestDesktopShortcutRejectsRemote(t *testing.T) {
	gotURL := stubShortcutCreator(t, "unused")
	s := &startup{port: 3000}
	rec := httptest.NewRecorder()

	makeDesktopShortcutHandler(s).ServeHTTP(rec, shortcutRequest(http.MethodPost, "192.168.1.44:51234"))

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, http.StatusForbidden, rec.Body.String())
	}
	if *gotURL != "" {
		t.Errorf("creator called with %q, want no call", *gotURL)
	}
}

// A non-POST request is refused without creating anything.
func TestDesktopShortcutRejectsNonPost(t *testing.T) {
	gotURL := stubShortcutCreator(t, "unused")
	s := &startup{port: 3000}
	rec := httptest.NewRecorder()

	makeDesktopShortcutHandler(s).ServeHTTP(rec, shortcutRequest(http.MethodGet, "127.0.0.1:51234"))

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, http.StatusMethodNotAllowed, rec.Body.String())
	}
	if *gotURL != "" {
		t.Errorf("creator called with %q, want no call", *gotURL)
	}
}

// The console binary launches its windowed sibling when one sits next to
// it; without a sibling it launches itself.
func TestAppExePathPrefersSibling(t *testing.T) {
	dir := t.TempDir()
	cli := filepath.Join(dir, "task-board-cli.exe")
	sibling := filepath.Join(dir, "task-board.exe")

	if got := appExePath(cli); got != cli {
		t.Errorf("missing sibling: got %q, want %q", got, cli)
	}
	if err := os.WriteFile(sibling, []byte("x"), 0o666); err != nil {
		t.Fatal(err)
	}
	if got := appExePath(cli); got != sibling {
		t.Errorf("with sibling: got %q, want %q", got, sibling)
	}
	if got := appExePath(sibling); got != sibling {
		t.Errorf("windowed exe: got %q, want %q", got, sibling)
	}
}
