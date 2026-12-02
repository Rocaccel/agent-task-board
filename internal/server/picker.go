// Package server — native folder picker for the "Projects directory" setting.
//
// The browser's webkitdirectory picker never exposes the absolute path of the
// chosen folder (only the first file's webkit-relative path), so the server
// opens a platform-native folder dialog and returns the path.
package server

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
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

// pickFolderWindows uses PowerShell's FolderBrowserDialog.
func pickFolderWindows() (string, error) {
	script := `
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = "Choose projects folder"
$d.ShowNewFolderButton = $true
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $d.SelectedPath
}
`
	dir, err := os.MkdirTemp("", "tb-pick-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	ps := filepath.Join(dir, "pick.ps1")
	if err := os.WriteFile(ps, []byte(script), 0o600); err != nil {
		return "", err
	}
	out, err := exec.Command("powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", ps).Output()
	if err != nil {
		return "", fmt.Errorf("folder picker failed: %w", err)
	}
	return strings.TrimSpace(string(out)), nil
}

// pickFolderDarwin uses AppleScript's choose folder.
func pickFolderDarwin() (string, error) {
	out, err := exec.Command("osascript", "-e", `POSIX path of (choose folder with prompt "Choose projects folder")`).Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 1 {
			return "", nil // cancelled
		}
		return "", fmt.Errorf("folder picker failed: %w", err)
	}
	return strings.TrimSpace(string(out)), nil
}

// pickFolderUnix uses zenity --file-selection --directory, falling back to kdialog.
func pickFolderUnix() (string, error) {
	out, err := exec.Command("zenity", "--file-selection", "--directory", "--title=Choose projects folder").Output()
	if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 1 {
			return "", nil // cancelled
		}
		out2, err2 := exec.Command("kdialog", "--getdirectory", ".").Output()
		if err2 != nil {
			return "", fmt.Errorf("folder picker failed: %w", err)
		}
		out = out2
	}
	return strings.TrimSpace(string(out)), nil
}

// ---------- /api/pick-folder ----------

func makePickFolderHandler() handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if r.Method != http.MethodGet {
			return &httpError{405, "method not allowed"}
		}
		path, err := pickFolder()
		if err != nil {
			return err
		}
		if path == "" {
			return &httpError{400, "folder not chosen"}
		}
		abs, err := filepath.Abs(path)
		if err != nil {
			return err
		}
		return sendJSON(w, 200, map[string]any{"path": abs})
	}
}
