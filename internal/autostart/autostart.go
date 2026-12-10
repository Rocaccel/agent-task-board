package autostart

import (
	"path/filepath"
	"strings"
)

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

func (m *Manager) IsEnabled() (bool, error) {
	return isEnabledPlatform(m.AppName)
}

func (m *Manager) Enable(exePath string, args ...string) error {
	fullCmd := quotePath(exePath)
	if len(args) > 0 {
		fullCmd += " " + strings.Join(args, " ")
	}
	return enablePlatform(m.AppName, m.DisplayName, fullCmd)
}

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
