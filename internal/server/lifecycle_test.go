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

// TestShutdownNilContext keeps one raw connection open so Shutdown must
// enter its polling loop, then shuts down with a nil context. Before the
// fix this panicked: net/http Server.Shutdown calls ctx.Done() on the nil
// interface while an active connection keeps closeIdleConns false.
func TestShutdownNilContext(t *testing.T) {
	base := t.TempDir()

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

	// Dial without sending a request: the server holds the conn as active
	// while it waits for the first byte.
	addr := strings.TrimSuffix(strings.TrimPrefix(app.URL(), "http://"), "/")
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	time.Sleep(100 * time.Millisecond) // let the server accept the conn

	go func() {
		time.Sleep(100 * time.Millisecond)
		_ = conn.Close()
	}()

	// While the conn is active, Shutdown must poll until it closes. If the
	// server never accepted the conn, Shutdown would return at the first
	// idle check without entering the loop; the elapsed guard catches that
	// false pass.
	start := time.Now()
	if err := app.Shutdown(nil); err != nil {
		t.Fatalf("Shutdown(nil): %v", err)
	}
	if elapsed := time.Since(start); elapsed < 90*time.Millisecond {
		t.Fatalf("Shutdown returned in %v without waiting for the active conn; fix path not exercised", elapsed)
	}
}

// TestAppConsoleLines: the console must print a click-to-open address, not
// the wildcard the listener reports ([]:port), plus the LAN line when the
// server is reachable from the network.
func TestAppConsoleLines(t *testing.T) {
	base := t.TempDir()

	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("probe listen: %v", err)
	}
	port := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()

	app, err := New(Options{Port: port, BaseDir: base, Lan: true})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if got := app.URL(); got != "" {
		t.Fatalf("URL() before Start = %q, want empty", got)
	}

	if _, err := app.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	t.Cleanup(func() { _ = app.Shutdown(nil) })

	want := "http://localhost:" + strconv.Itoa(port) + "/"
	if got := app.URL(); got != want {
		t.Errorf("URL() = %q, want %q", got, want)
	}

	lines := app.addressLines()
	if lines[0] != "Task Board: "+want {
		t.Errorf("first line = %q, want %q", lines[0], "Task Board: "+want)
	}
	// The LAN line needs a non-loopback IPv4 address, so a machine
	// without one prints a single line.
	if len(lines) > 2 {
		t.Fatalf("addressLines() = %d lines, want 1 or 2", len(lines))
	}
	if len(lines) == 2 && !strings.HasPrefix(lines[1], "LAN: http://") {
		t.Errorf("second line = %q, want a LAN: address", lines[1])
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
