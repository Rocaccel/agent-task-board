// Package server — desktop shortcut that opens this board as an
// application window.
//
// The shortcut runs on the machine that hosts the server, so the endpoint
// is loopback-only like the other server-local settings:
//
//   - Windows: a .lnk file on the Desktop pointing at the windowed
//     task-board.exe with --connect <board URL>
//   - Linux: a .desktop file on the Desktop with the same target
package server

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// shortcutBaseName is the desktop entry name without its extension. A
// repeat click overwrites the existing entry, so the stored board address
// never goes stale.
const shortcutBaseName = "Task Board"

// createDesktopShortcut builds the shortcut for url and returns its path.
// Tests replace it so they never write to the real desktop.
var createDesktopShortcut = createDesktopShortcutForOS

// makeDesktopShortcutHandler handles POST /api/desktop-shortcut.
func makeDesktopShortcutHandler(s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodPost {
			return &httpError{405, "method not allowed"}
		}
		// The shortcut lands on the server machine's desktop; a remote
		// client must never create files there.
		if !isLoopbackIP(remoteAddr(r)) {
			return &httpError{403, "desktop shortcut is available only on the local machine"}
		}
		if err := assertMutationRequest(r, s.port); err != nil {
			return err
		}
		body, err := readJsonBody(r)
		if err != nil {
			return err
		}
		if body == nil {
			return errNullBody
		}
		path, err := createDesktopShortcut("http://" + r.Host + "/")
		if err != nil {
			return &httpError{500, err.Error()}
		}
		return sendJSON(w, 200, map[string]any{"ok": true, "path": path})
	}
}

func createDesktopShortcutForOS(url string) (string, error) {
	switch runtime.GOOS {
	case "windows":
		return createWindowsShortcut(url)
	case "linux":
		return createLinuxShortcut(url)
	default:
		return "", fmt.Errorf("desktop shortcut is not supported on %s", runtime.GOOS)
	}
}

func desktopDir() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	dir := filepath.Join(home, "Desktop")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("cannot create desktop shortcut: %w", err)
	}
	return dir, nil
}

// appExePath returns the windowed executable to launch. When this process
// is the console binary, its windowed sibling in the same folder wins (the
// release layout ships both side by side); otherwise the current
// executable is the only candidate.
func appExePath(exe string) string {
	name := "task-board"
	if strings.HasSuffix(exe, ".exe") {
		name += ".exe"
	}
	sibling := filepath.Join(filepath.Dir(exe), name)
	if _, err := os.Stat(sibling); err == nil {
		return sibling
	}
	return exe
}

const windowsShortcutScript = `$s = (New-Object -COM WScript.Shell).CreateShortcut($env:TB_SHORTCUT_PATH)` +
	`; $s.TargetPath = $env:TB_SHORTCUT_TARGET` +
	`; $s.Arguments = $env:TB_SHORTCUT_ARGS` +
	`; $s.WorkingDirectory = $env:TB_SHORTCUT_WORKDIR` +
	`; $s.IconLocation = $env:TB_SHORTCUT_TARGET + ',0'` +
	`; $s.Description = 'Task Board'` +
	`; $s.Save()`

// createWindowsShortcut writes "Task Board.lnk" on the Desktop via the
// shell shortcut COM object. Paths travel in environment variables, so no
// PowerShell quoting of user paths is needed.
func createWindowsShortcut(url string) (string, error) {
	desktop, err := desktopDir()
	if err != nil {
		return "", err
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	target := appExePath(exe)
	shortcut := filepath.Join(desktop, shortcutBaseName+".lnk")

	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", windowsShortcutScript)
	cmd.Env = append(os.Environ(),
		"TB_SHORTCUT_PATH="+shortcut,
		"TB_SHORTCUT_TARGET="+target,
		"TB_SHORTCUT_ARGS=--connect "+url,
		"TB_SHORTCUT_WORKDIR="+filepath.Dir(target),
	)
	var stderr strings.Builder
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("cannot create desktop shortcut: %s", problemText(stderr.String(), err))
	}
	if _, err := os.Stat(shortcut); err != nil {
		return "", fmt.Errorf("cannot create desktop shortcut: %s", problemText(stderr.String(), err))
	}
	return shortcut, nil
}

func createLinuxShortcut(url string) (string, error) {
	desktop, err := desktopDir()
	if err != nil {
		return "", err
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	target := appExePath(exe)
	path := filepath.Join(desktop, shortcutBaseName+".desktop")
	content := "[Desktop Entry]\n" +
		"Type=Application\n" +
		"Name=" + shortcutBaseName + "\n" +
		"Exec=" + strconv.Quote(target) + " --connect " + url + "\n" +
		"Terminal=false\n" +
		"Categories=Utility;\n"
	if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
		return "", fmt.Errorf("cannot create desktop shortcut: %w", err)
	}
	return path, nil
}
