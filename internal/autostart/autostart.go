package autostart

import (
	"path/filepath"
	"strings"
)

// Manager handles system autostart configuration.
type Manager struct {
	AppName string
	DisplayName string
}

func NewManager(appName, displayName string) *Manager {
	return &Manager{
		AppName: appName,
		DisplayName: displayName,
	}
}

// IsEnabled checks if autostart is currently enabled.
func (m *Manager) IsEnabled() (bool, error) {
	return isEnabledPlatform(m.AppName)
}

// Enable enables system autostart with the given executable path and extra arguments (e.g. --consoleless).
func (m *Manager) Enable(exePath string, args ...string) error {
	fullCmd := quotePath(exePath)
	if len(args) > 0 {
		fullCmd += " " + strings.Join(args, " ")
	}
	return enablePlatform(m.AppName, m.DisplayName, fullCmd)
}

// Disable disables system autostart.
func (m *Manager) Disable() error {
	return disablePlatform(m.AppName)
}

func quotePath(p string) string {
	abs, err := filepath.Abs(p)
	if err == nil {
		p = abs
	}
	if strings.Contains(p, " ") && !strings.HasPrefix(p, "\"") {
		return "\"" + p + "\""
	}
	return p
}
