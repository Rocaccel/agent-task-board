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

const shortcutBaseName = "Task Board"

var createDesktopShortcut = createDesktopShortcutForOS

func makeDesktopShortcutHandler(s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodPost {
			return &httpError{405, "method not allowed"}
		}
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

func defaultBrowserWindows() (string, error) {
	progID, err := queryRegistryValue(`HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice`, "ProgId")
	if err != nil {
		return "", err
	}
	command, err := queryRegistryValue(`HKCR\`+progID+`\shell\open\command`, "")
	if err != nil {
		return "", err
	}
	exe := exeFromOpenCommand(command)
	if exe == "" {
		return "", fmt.Errorf("cannot find default browser")
	}
	if _, err := os.Stat(exe); err != nil {
		return "", fmt.Errorf("cannot find default browser: %w", err)
	}
	return exe, nil
}

func queryRegistryValue(key, name string) (string, error) {
	args := []string{"query", key}
	if name == "" {
		args = append(args, "/ve")
	} else {
		args = append(args, "/v", name)
	}
	out, err := exec.Command("reg.exe", args...).Output()
	if err != nil {
		return "", fmt.Errorf("cannot find default browser: %w", err)
	}
	data := parseRegistryString(out)
	if data == "" {
		return "", fmt.Errorf("cannot find default browser")
	}
	return data, nil
}

func parseRegistryString(out []byte) string {
	for _, line := range strings.Split(string(out), "\n") {
		if idx := strings.Index(line, "REG_SZ"); idx >= 0 {
			return strings.TrimSpace(line[idx+len("REG_SZ"):])
		}
	}
	return ""
}

func exeFromOpenCommand(command string) string {
	command = strings.TrimSpace(command)
	if command == "" {
		return ""
	}
	if command[0] == '"' {
		if end := strings.Index(command[1:], `"`); end >= 0 {
			return command[1 : 1+end]
		}
	}
	if idx := strings.Index(strings.ToLower(command), ".exe"); idx >= 0 {
		return command[:idx+len(".exe")]
	}
	fields := strings.Fields(command)
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}

func defaultBrowserLinux() (string, error) {
	id := ""
	if out, err := exec.Command("xdg-mime", "query", "default", "x-scheme-handler/http").Output(); err == nil {
		id = strings.TrimSpace(string(out))
	}
	if id == "" {
		if out, err := exec.Command("xdg-settings", "get", "default-web-browser").Output(); err == nil {
			id = strings.TrimSpace(string(out))
		}
	}
	if id == "" {
		return "", fmt.Errorf("cannot find default browser")
	}
	for _, dir := range desktopEntryDirs() {
		data, err := os.ReadFile(filepath.Join(dir, id))
		if err != nil {
			continue
		}
		exe := exeFromDesktopEntry(string(data))
		if exe == "" {
			continue
		}
		if !strings.Contains(exe, "/") {
			if resolved, err := exec.LookPath(exe); err == nil {
				return resolved, nil
			}
			continue
		}
		if _, err := os.Stat(exe); err != nil {
			continue
		}
		return exe, nil
	}
	return "", fmt.Errorf("cannot find default browser")
}

func desktopEntryDirs() []string {
	var dirs []string
	if v := os.Getenv("XDG_DATA_HOME"); v != "" {
		dirs = append(dirs, filepath.Join(v, "applications"))
	} else if home, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs, filepath.Join(home, ".local", "share", "applications"))
	}
	dataDirs := os.Getenv("XDG_DATA_DIRS")
	if dataDirs == "" {
		dataDirs = "/usr/local/share:/usr/share"
	}
	for _, dir := range strings.Split(dataDirs, ":") {
		if dir != "" {
			dirs = append(dirs, filepath.Join(dir, "applications"))
		}
	}
	return dirs
}

func exeFromDesktopEntry(content string) string {
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if !strings.HasPrefix(line, "Exec=") {
			continue
		}
		value := strings.TrimSpace(strings.TrimPrefix(line, "Exec="))
		if strings.HasPrefix(value, `"`) {
			if end := strings.Index(value[1:], `"`); end >= 0 {
				return value[1 : 1+end]
			}
		}
		fields := strings.Fields(value)
		if len(fields) > 0 && fields[0] == "env" {
			fields = fields[1:]
			for len(fields) > 0 && strings.Contains(fields[0], "=") {
				fields = fields[1:]
			}
		}
		if len(fields) > 0 {
			return fields[0]
		}
	}
	return ""
}

const windowsShortcutScript = `$s = (New-Object -COM WScript.Shell).CreateShortcut($env:TB_SHORTCUT_PATH)` +
	`; $s.TargetPath = $env:TB_SHORTCUT_TARGET` +
	`; $s.Arguments = $env:TB_SHORTCUT_ARGS` +
	`; $s.WorkingDirectory = $env:TB_SHORTCUT_WORKDIR` +
	`; $s.IconLocation = $env:TB_SHORTCUT_TARGET + ',0'` +
	`; $s.Description = 'Task Board'` +
	`; $s.Save()`

func createWindowsShortcut(url string) (string, error) {
	desktop, err := desktopDir()
	if err != nil {
		return "", err
	}
	target, err := defaultBrowserWindows()
	if err != nil {
		return "", err
	}
	shortcut := filepath.Join(desktop, shortcutBaseName+".lnk")

	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", windowsShortcutScript)
	cmd.Env = append(os.Environ(),
		"TB_SHORTCUT_PATH="+shortcut,
		"TB_SHORTCUT_TARGET="+target,
		"TB_SHORTCUT_ARGS=--app="+url,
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
	target, err := defaultBrowserLinux()
	if err != nil {
		return "", err
	}
	path := filepath.Join(desktop, shortcutBaseName+".desktop")
	content := "[Desktop Entry]\n" +
		"Type=Application\n" +
		"Name=" + shortcutBaseName + "\n" +
		"Exec=" + strconv.Quote(target) + " --app=" + url + "\n" +
		"Terminal=false\n" +
		"Categories=Utility;\n"
	if err := os.WriteFile(path, []byte(content), 0o755); err != nil {
		return "", fmt.Errorf("cannot create desktop shortcut: %w", err)
	}
	return path, nil
}
