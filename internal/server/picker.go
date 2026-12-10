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

func runCapture(name string, args ...string) (string, string, error) {
	cmd := exec.Command(name, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), stderr.String(), err
}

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

func isCancelExit(err error, stderr string) bool {
	var exitErr *exec.ExitError
	return errors.As(err, &exitErr) && exitErr.ExitCode() == 1 && strings.TrimSpace(stderr) == ""
}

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


var pickFolderMu sync.Mutex

func makePickFolderHandler() handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if r.Method != http.MethodGet {
			return &httpError{405, "method not allowed"}
		}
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
			return sendJSON(w, 200, map[string]any{"path": ""})
		}
		abs, err := filepath.Abs(path)
		if err != nil {
			return err
		}
		return sendJSON(w, 200, map[string]any{"path": abs})
	}
}
