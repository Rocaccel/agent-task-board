package server

import (
	"net/http"
	"net/http/httptest"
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

// reg.exe output carries the value after REG_SZ, spaces included.
func TestParseRegistryString(t *testing.T) {
	out := "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice\r\n    ProgId    REG_SZ    MSEdgeHTM\r\n"
	if got := parseRegistryString([]byte(out)); got != "MSEdgeHTM" {
		t.Errorf("got %q, want %q", got, "MSEdgeHTM")
	}
	out = "    (Default)    REG_SZ    \"C:\\Program Files\\Browser\\browser.exe\" --single-argument %1\r\n"
	want := `"C:\Program Files\Browser\browser.exe" --single-argument %1`
	if got := parseRegistryString([]byte(out)); got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if got := parseRegistryString([]byte("no value here")); got != "" {
		t.Errorf("missing value: got %q, want empty", got)
	}
}

// The open command names the default browser executable, quoted or not.
func TestExeFromOpenCommand(t *testing.T) {
	cases := map[string]string{
		`"C:\Program Files\Browser\browser.exe" --single-argument %1`: `C:\Program Files\Browser\browser.exe`,
		`C:\Program Files\Browser\browser.exe --single-argument %1`:   `C:\Program Files\Browser\browser.exe`,
		`browser --single-argument %1`:                                `browser`,
		``:                                                            ``,
	}
	for command, want := range cases {
		if got := exeFromOpenCommand(command); got != want {
			t.Errorf("command %q: got %q, want %q", command, got, want)
		}
	}
}

// A .desktop Exec line names the default browser executable first.
func TestExeFromDesktopEntry(t *testing.T) {
	content := "[Desktop Entry]\nExec=\"/opt/my browser/browser\" --app=%U\n"
	if got := exeFromDesktopEntry(content); got != "/opt/my browser/browser" {
		t.Errorf("quoted: got %q, want %q", got, "/opt/my browser/browser")
	}
	content = "[Desktop Entry]\nExec=chromium --app=%U\n"
	if got := exeFromDesktopEntry(content); got != "chromium" {
		t.Errorf("plain: got %q, want %q", got, "chromium")
	}
	content = "[Desktop Entry]\nExec=env FOO=1 chromium --app=%U\n"
	if got := exeFromDesktopEntry(content); got != "chromium" {
		t.Errorf("env wrapper: got %q, want %q", got, "chromium")
	}
	if got := exeFromDesktopEntry("[Desktop Entry]\nName=x\n"); got != "" {
		t.Errorf("missing Exec: got %q, want empty", got)
	}
}
