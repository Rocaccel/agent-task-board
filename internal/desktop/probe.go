// Package desktop — helpers shared by the windowed entry point. These files
// have no build tag, so they compile on every platform. The window itself is
// behind open_windows.go / open_stub.go.
package desktop

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// ErrUnsupported is returned when the current platform has no window
// implementation yet (Linux, macOS before a port is written).
var ErrUnsupported = errors.New("windowed mode is not supported on this platform")

// ErrNoRuntime is returned when the WebView2 Runtime is missing on Windows.
var ErrNoRuntime = errors.New("WebView2 Runtime is not installed")

// NormalizeAddress turns a user-typed address into a full URL the window can
// open. A missing scheme becomes http://, a missing port becomes 3000, and a
// missing path becomes /. Only http and https are accepted.
func NormalizeAddress(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("address is empty")
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("invalid address %q: %w", raw, err)
	}
	switch u.Scheme {
	case "http", "https":
	default:
		return "", fmt.Errorf("unsupported scheme %q", u.Scheme)
	}
	host := u.Hostname()
	if host == "" {
		return "", errors.New("address has no host")
	}
	port := u.Port()
	if port == "" {
		port = "3000"
	}
	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	out := u.Scheme + "://" + net.JoinHostPort(host, port) + path
	if u.RawQuery != "" {
		out += "?" + u.RawQuery
	}
	if u.Fragment != "" {
		out += "#" + u.Fragment
	}
	return out, nil
}

// ProbeLocalURL reports whether the board server owns url. It requires a 200
// JSON answer to /api/state carrying the "app":"task-board" marker, so the
// window never attaches to an unrelated process on the same port. Any failure
// (unreachable, wrong status, unreadable body) means false: the caller only
// needs the yes/no answer.
func ProbeLocalURL(url string, timeout time.Duration) bool {
	client := &http.Client{Timeout: timeout}
	res, err := client.Get(strings.TrimRight(url, "/") + "/api/state")
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return false
	}
	body, err := io.ReadAll(res.Body)
	if err != nil {
		return false
	}
	return strings.Contains(string(body), `"app":"task-board"`)
}

// ProbeRemote reports whether anything answers at url. Any HTTP response,
// including 401 and the PIN page, counts as reachable. Only a transport error
// means unreachable.
func ProbeRemote(url string, timeout time.Duration) bool {
	client := &http.Client{Timeout: timeout}
	res, err := client.Get(strings.TrimRight(url, "/") + "/")
	if err != nil {
		return false
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, res.Body)
	return true
}

// windowConfigDir is ~/.task-board-desktop. Tests may set stateDirOverride to a
// temp dir so they do not touch the real config folder. The desktop app keeps
// its own state (for example the last opened address) separate from the
// console server config that lives in ~/.task-board/config.json.
var stateDirOverride string

func windowConfigDir() (string, error) {
	if stateDirOverride != "" {
		return stateDirOverride, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".task-board-desktop"), nil
}

// windowStateFile is ~/.task-board-desktop/window.json.
func windowStateFile() (string, error) {
	dir, err := windowConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "window.json"), nil
}

// LoadWindowState reads the last window state. A missing or broken file is an
// empty state, never an error.
func LoadWindowState() (map[string]any, error) {
	path, err := windowStateFile()
	if err != nil {
		return map[string]any{}, nil
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return map[string]any{}, nil
	}
	var state map[string]any
	if err := json.Unmarshal(data, &state); err != nil || state == nil {
		return map[string]any{}, nil
	}
	return state, nil
}

// SaveWindowState writes the window state to ~/.task-board/window.json.
func SaveWindowState(state map[string]any) error {
	path, err := windowStateFile()
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(path, data, 0o666)
}
