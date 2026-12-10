package server

import (
	"net"
	"sync/atomic"
	"testing"
)

func freePort(t *testing.T) int {
	t.Helper()
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("probe listen: %v", err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()
	return port
}

func TestAppOpensBrowserWithoutConsoleless(t *testing.T) {
	base := t.TempDir()
	var calls int32
	var gotURL string
	prev := openBrowserFn
	openBrowserFn = func(url string) error {
		atomic.AddInt32(&calls, 1)
		gotURL = url
		return nil
	}
	t.Cleanup(func() { openBrowserFn = prev })

	app, err := New(Options{Port: freePort(t), BaseDir: base})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if _, err := app.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = app.Shutdown(nil) })

	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("openBrowser calls = %d, want 1", calls)
	}
	if gotURL != app.URL() {
		t.Fatalf("openBrowser url = %q, want %q", gotURL, app.URL())
	}
}

func TestAppSkipsBrowserWithConsoleless(t *testing.T) {
	base := t.TempDir()
	var calls int32
	prev := openBrowserFn
	openBrowserFn = func(url string) error {
		atomic.AddInt32(&calls, 1)
		return nil
	}
	t.Cleanup(func() { openBrowserFn = prev })

	app, err := New(Options{Port: freePort(t), BaseDir: base, Consoleless: true})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if _, err := app.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = app.Shutdown(nil) })

	if atomic.LoadInt32(&calls) != 0 {
		t.Fatalf("openBrowser calls = %d, want 0", calls)
	}
}
