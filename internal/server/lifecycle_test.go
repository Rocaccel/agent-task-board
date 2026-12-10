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

func TestAppStartShutdown(t *testing.T) {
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

	_, err = net.Listen("tcp", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		t.Fatalf("port not freed: %v", err)
	}
}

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

	start := time.Now()
	if err := app.Shutdown(nil); err != nil {
		t.Fatalf("Shutdown(nil): %v", err)
	}
	if elapsed := time.Since(start); elapsed < 90*time.Millisecond {
		t.Fatalf("Shutdown returned in %v without waiting for the active conn; fix path not exercised", elapsed)
	}
}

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
	if len(lines) > 2 {
		t.Fatalf("addressLines() = %d lines, want 1 or 2", len(lines))
	}
	if len(lines) == 2 && !strings.HasPrefix(lines[1], "LAN: http://") {
		t.Errorf("second line = %q, want a LAN: address", lines[1])
	}
}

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
