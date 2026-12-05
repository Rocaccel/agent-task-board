// Package server — native folder picker for the "Projects directory" setting.
//
// The browser's webkitdirectory picker never exposes the absolute path of the
// chosen folder (only the first file's webkit-relative path), so the server
// opens a platform-native folder dialog and returns the path:
//
//   - Windows: SHBrowseForFolder in-process (picker_windows.go)
//   - macOS:   osascript "choose folder"
//   - Linux:   zenity, falling back to kdialog
//
// The dialog lives on the machine that runs the server, so the endpoint is
// loopback-only and only one dialog may be open at a time.
package server

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// pickFolder opens a platform-native folder dialog and returns the chosen
// absolute path, or "" when the user cancelled.
func pickFolder() (string, error) {
	switch runtime.GOOS {
	case "windows":
		return pickFolderWindows()
	case "darwin":
		return pickFolderDarwin()
	default:
		return pickFolderUnix()
	}
}

// runCapture runs a dialog tool and returns its trimmed stdout and stderr.
func runCapture(name string, args ...string) (string, string, error) {
	cmd := exec.Command(name, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), stderr.String(), err
}

// problemText prefers the tool's own stderr (one line) over the Go error.
func problemText(stderr string, err error) string {
	if s := strings.TrimSpace(stderr); s != "" {
		if i := strings.IndexByte(s, '\n'); i >= 0 {
			s = strings.TrimSpace(s[:i])
		}
		return s
	}
	if err != nil {
		return err.Error()
	}
	return "unknown error"
}

// isCancelExit reports a dialog tool exit caused by the user cancelling:
// exit code 1 and nothing on stderr. Errors like a missing DISPLAY write to
// stderr, and a missing binary fails before the process even starts.
func isCancelExit(err error, stderr string) bool {
	var exitErr *exec.ExitError
	return errors.As(err, &exitErr) && exitErr.ExitCode() == 1 && strings.TrimSpace(stderr) == ""
}

// pickFolderDarwin uses AppleScript's choose folder. Cancelling prints
// "User canceled. (-128)" and exits 1; any other exit is a real error.
func pickFolderDarwin() (string, error) {
	out, stderrText, err := runCapture("osascript", "-e", `POSIX path of (choose folder with prompt "Choose projects folder")`)
	if err != nil {
		lower := strings.ToLower(stderrText)
		if strings.Contains(stderrText, "(-128)") || strings.Contains(lower, "user canceled") || strings.Contains(lower, "user cancelled") {
			return "", nil
		}
		return "", fmt.Errorf("folder picker failed: %s", problemText(stderrText, err))
	}
	return out, nil
}

// pickFolderUnix uses zenity --file-selection --directory, falling back to
// kdialog only when zenity itself fails (never after a user cancel).
func pickFolderUnix() (string, error) {
	out, stderrText, err := runCapture("zenity", "--file-selection", "--directory", "--title=Choose projects folder")
	if err == nil {
		return out, nil
	}
	if isCancelExit(err, stderrText) {
		return "", nil // user cancelled in zenity
	}
	zenityProblem := problemText(stderrText, err)

	out, stderrText, err = runCapture("kdialog", "--getdirectory", ".")
	if err == nil {
		return out, nil
	}
	if isCancelExit(err, stderrText) {
		return "", nil // user cancelled in kdialog
	}
	return "", fmt.Errorf("folder picker failed: zenity: %s; kdialog: %s", zenityProblem, problemText(stderrText, err))
}

// ---------- /api/pick-folder ----------

// pickFolderMu guards against stacked dialogs: a second request while a
// dialog is open gets 409 instead of opening another dialog behind the app.
var pickFolderMu sync.Mutex

func makePickFolderHandler() handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if r.Method != http.MethodGet {
			return &httpError{405, "method not allowed"}
		}
		// The dialog opens on the server machine's desktop. A remote
		// client can never see or answer it, so refuse like other
		// server-local settings.
		if !isLoopbackIP(remoteAddr(r)) {
			return &httpError{403, "folder picker is available only on the local machine"}
		}
		if !pickFolderMu.TryLock() {
			return &httpError{409, "folder picker is already open"}
		}
		defer pickFolderMu.Unlock()

		path, err := pickFolder()
		if err != nil {
			return &httpError{500, err.Error()}
		}
		if path == "" {
			// User cancelled: 200 with an empty path keeps the current
			// field value and shows no error.
			return sendJSON(w, 200, map[string]any{"path": ""})
		}
		abs, err := filepath.Abs(path)
		if err != nil {
			return err
		}
		return sendJSON(w, 200, map[string]any{"path": abs})
	}
}
