//go:build !windows
// +build !windows

package autostart

import (
	"os"
	"path/filepath"
	"strings"
)

func isEnabledPlatform(appName string) (bool, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return false, err
	}

	plistPath := filepath.Join(home, "Library", "LaunchAgents", "com."+strings.ToLower(appName)+".plist")
	if _, err := os.Stat(plistPath); err == nil {
		return true, nil
	}

	desktopPath := filepath.Join(home, ".config", "autostart", strings.ToLower(appName)+".desktop")
	if _, err := os.Stat(desktopPath); err == nil {
		return true, nil
	}

	return false, nil
}

func enablePlatform(appName, displayName, fullCmd string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}

	if _, err := os.Stat(filepath.Join(home, "Library")); err == nil {
		dir := filepath.Join(home, "Library", "LaunchAgents")
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
		plistPath := filepath.Join(dir, "com."+strings.ToLower(appName)+".plist")
		
		content := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.` + strings.ToLower(appName) + `</string>
    <key>ProgramArguments</key>
    <array>
        <string>` + strings.ReplaceAll(fullCmd, `"`, "") + `</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
`
		return os.WriteFile(plistPath, []byte(content), 0644)
	}

	dir := filepath.Join(home, ".config", "autostart")
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	desktopPath := filepath.Join(dir, strings.ToLower(appName)+".desktop")
	content := `[Desktop Entry]
Type=Application
Name=` + displayName + `
Exec=` + fullCmd + `
X-GNOME-Autostart-enabled=true
`
	return os.WriteFile(desktopPath, []byte(content), 0644)
}

func disablePlatform(appName string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}

	plistPath := filepath.Join(home, "Library", "LaunchAgents", "com."+strings.ToLower(appName)+".plist")
	_ = os.Remove(plistPath)

	desktopPath := filepath.Join(home, ".config", "autostart", strings.ToLower(appName)+".desktop")
	_ = os.Remove(desktopPath)

	return nil
}
