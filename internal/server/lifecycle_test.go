// Package server — lifecycle tests for App: listen, serve, shut down.
package server

import (
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/config"
)

// TestAppStartShutdown starts a server on an ephemeral port, queries
// /api/state, shuts down, and confirms the port is free.
func TestAppStartShutdown(t *testing.T) {
	base := t.TempDir()

	// Reserve a free port first so the test does not collide with another
	// instance already running on 3000.
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("probe listen: %v", err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()

	app, err := New(Options{Port: port, BaseDir: base})
	if err != nil {
		t.Fatalf("New: %v", err)
	}

	if _, err := app.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = app.Shutdown(nil) })

	client := &http.Client{Timeout: 5 * time.Second}
	res, err := client.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/api/state")
	if err != nil {
		t.Fatalf("get /api/state: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("status %d: %s", res.StatusCode, res.Status)
	}
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	if !strings.Contains(string(body), `"app":"task-board"`) {
		t.Fatalf("missing app marker in %q", string(body))
	}

	if err := app.Shutdown(nil); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	// The port must accept a new listener after shutdown.
	_, err = net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		t.Fatalf("port not freed: %v", err)
	}
}

// TestResolvePort applies flag > env > config > default.
func TestResolvePort(t *testing.T) {
	cfg := config.Load()
	if got := resolvePort("", cfg, 0); got != 3000 {
		t.Fatalf("default: got %d, want 3000", got)
	}
	if got := resolvePort("", cfg, 9000); got != 9000 {
		t.Fatalf("flag: got %d, want 9000", got)
	}
	if got := resolvePort("5000", cfg, 0); got != 5000 {
		t.Fatalf("env: got %d, want 5000", got)
	}
	if got := resolvePort("5000", cfg, 9000); got != 9000 {
		t.Fatalf("flag beats env: got %d, want 9000", got)
	}
}
