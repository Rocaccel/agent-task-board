package desktop

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNormalizeAddress(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"192.168.1.5", "http://192.168.1.5:3000/"},
		{"192.168.1.5:4000", "http://192.168.1.5:4000/"},
		{"https://board.example.com", "https://board.example.com:3000/"},
		{"http://localhost:3000/", "http://localhost:3000/"},
		{"  127.0.0.1  ", "http://127.0.0.1:3000/"},
	}
	for _, c := range cases {
		got, err := NormalizeAddress(c.in)
		if err != nil {
			t.Errorf("NormalizeAddress %q: unexpected error %v", c.in, err)
			continue
		}
		if got != c.want {
			t.Errorf("NormalizeAddress %q: got %q, want %q", c.in, got, c.want)
		}
	}

	bad := []string{"", "ftp://host", "://", "http://"}
	for _, b := range bad {
		if _, err := NormalizeAddress(b); err == nil {
			t.Errorf("NormalizeAddress %q: expected error, got none", b)
		}
	}
}

func TestProbeLocalURL(t *testing.T) {
	// Our server: /api/state returns the app marker.
	ours := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/state" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"app":"task-board","sse":0}`))
			return
		}
		w.WriteHeader(404)
	}))
	defer ours.Close()

	ok := ProbeLocalURL(ours.URL, 2*time.Second)
	if !ok {
		t.Errorf("our server: got false, want true")
	}

	// Not our server: no marker.
	notOurs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"app":"other","sse":0}`))
	}))
	defer notOurs.Close()

	ok = ProbeLocalURL(notOurs.URL, 2*time.Second)
	if ok {
		t.Errorf("other server: got true, want false")
	}

	// No server at all.
	ok = ProbeLocalURL("http://127.0.0.1:1", 200*time.Millisecond)
	if ok {
		t.Errorf("dead port: got true, want false")
	}
}

func TestProbeRemote(t *testing.T) {
	// Any response counts.
	for _, code := range []int{200, 401, 403, 500} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(code)
		}))
		ok := ProbeRemote(srv.URL, 2*time.Second)
		if !ok {
			t.Errorf("status %d: got false, want true", code)
		}
		srv.Close()
	}

	// Unreachable.
	ok := ProbeRemote("http://127.0.0.1:1", 200*time.Millisecond)
	if ok {
		t.Errorf("dead port: got true, want false")
	}

	// Bad scheme is treated as unreachable (http client cannot dial it).
	ok = ProbeRemote("ftp://host", 2*time.Second)
	if ok {
		t.Errorf("ftp scheme: got true, want false")
	}
}

func TestLoadSaveWindowState(t *testing.T) {
	dir := t.TempDir()

	state := loadWindowState(dir)
	if len(state) != 0 {
		t.Fatalf("expected empty state, got %v", state)
	}

	if err := saveWindowState(dir, map[string]any{"last": "http://127.0.0.1:3000/"}); err != nil {
		t.Fatalf("saveWindowState: %v", err)
	}
	state = loadWindowState(dir)
	if state["last"] != "http://127.0.0.1:3000/" {
		t.Fatalf("state not persisted: %v", state)
	}

	// A broken state file reads as an empty state, never an error.
	if err := os.WriteFile(windowStateFile(dir), []byte("{broken"), 0o666); err != nil {
		t.Fatalf("write broken state: %v", err)
	}
	if state := loadWindowState(dir); len(state) != 0 {
		t.Fatalf("expected empty state for broken file, got %v", state)
	}
}

func TestPublicWindowStateWrappers(t *testing.T) {
	home := t.TempDir()
	t.Setenv("USERPROFILE", home) // Windows
	t.Setenv("HOME", home)        // Unix

	if err := SaveWindowState(map[string]any{"last": "http://127.0.0.1:3000/"}); err != nil {
		t.Fatalf("SaveWindowState: %v", err)
	}
	if _, err := os.Stat(filepath.Join(home, ".task-board-desktop", "window.json")); err != nil {
		t.Fatalf("state file not created under fake home: %v", err)
	}
	state, err := LoadWindowState()
	if err != nil {
		t.Fatalf("LoadWindowState: %v", err)
	}
	if state["last"] != "http://127.0.0.1:3000/" {
		t.Fatalf("state not persisted via wrappers: %v", state)
	}
}

func TestNormalizeAddressKeepsQueryAndFragment(t *testing.T) {
	got, err := NormalizeAddress("192.168.1.5:4000/board?project=x#section")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	want := "http://192.168.1.5:4000/board?project=x#section"
	if got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}
