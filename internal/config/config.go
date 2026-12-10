// Package config reads and writes the user settings file
// (~/.task-board/config.json) and resolves the startup settings.
package config

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Store is the user settings file. The raw map keeps unknown keys so a save
// does not drop settings another version wrote.
type Store struct {
	Dir  string
	File string
	raw  map[string]any
	home string
}

// Load reads the settings file. A missing or broken file is an empty config.
func Load() *Store {
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, ".task-board")
	file := filepath.Join(dir, "config.json")
	s := &Store{Dir: dir, File: file, raw: map[string]any{}, home: home}
	data, err := os.ReadFile(file)
	if err != nil {
		return s
	}
	var cfg map[string]any
	if err := json.Unmarshal(data, &cfg); err != nil || cfg == nil {
		return s
	}
	s.raw = cfg
	return s
}

// Raw returns the loaded settings (read-only).
func (s *Store) Raw() map[string]any { return s.raw }

// Home is the user home directory used for %USERPROFILE%.
func (s *Store) Home() string { return s.home }

func (s *Store) string(key string) (string, bool) {
	v, ok := s.raw[key]
	if !ok {
		return "", false
	}
	str, ok := v.(string)
	return str, ok
}

// BaseDir resolves the board folder: TODO_BASE_DIR, then the saved value,
// then %USERPROFILE%/agent-task-board.
func (s *Store) BaseDir(envDir string) string {
	if envDir != "" {
		abs, err := filepath.Abs(envDir)
		if err == nil {
			return abs
		}
		return envDir
	}
	if dir, ok := s.string("baseDir"); ok && strings.TrimSpace(dir) != "" {
		abs, err := filepath.Abs(s.expand(strings.TrimSpace(dir)))
		if err != nil {
			return s.expand(strings.TrimSpace(dir))
		}
		return abs
	}
	return filepath.Join(s.home, "agent-task-board")
}

var userProfile = regexp.MustCompile(`(?i)%USERPROFILE%`)

func (s *Store) expand(p string) string {
	return userProfile.ReplaceAllString(p, s.home)
}

// Expand replaces every %USERPROFILE% placeholder in p with the home
// directory. Exported for the server's baseDir resolution.
func (s *Store) Expand(p string) string {
	return s.expand(p)
}

// LanAccess reports the LAN setting. When the key is unset the default is
// true (LAN access enabled). Only an explicit false disables it.
func (s *Store) LanAccess() bool {
	v, ok := s.raw["lanAccess"].(bool)
	if !ok {
		return true
	}
	return v
}

// AutoStart reports the auto-start setting.
func (s *Store) AutoStart() bool {
	v, ok := s.raw["autoStart"].(bool)
	if !ok {
		return false
	}
	return v
}

// Pin returns the configured 4-digit PIN, or "0000" when unset or invalid.
func (s *Store) Pin() string {
	pin, ok := s.string("pin")
	if !ok {
		return "0000"
	}
	pin = strings.TrimSpace(pin)
	if !IsFourDigits(pin) {
		return "0000"
	}
	return pin
}

// IsFourDigits reports whether s is exactly four ASCII digits (a PIN shape).
func IsFourDigits(s string) bool {
	if len(s) != 4 {
		return false
	}
	for i := 0; i < 4; i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// SessionSecret returns a valid saved secret, or "" when absent.
func (s *Store) SessionSecret() string {
	secret, ok := s.string("sessionSecret")
	if !ok || len(secret) != 64 {
		return ""
	}
	for i := 0; i < len(secret); i++ {
		c := secret[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return ""
		}
	}
	return secret
}

// ParsePort parses a port value: integer in 1..65535, otherwise 0.
func ParsePort(value any) int {
	var n float64
	switch x := value.(type) {
	case nil:
		return 0
	case float64:
		n = x
	case string:
		trimmed := strings.TrimSpace(x)
		if trimmed == "" {
			return 0
		}
		parsed, err := strconv.ParseFloat(trimmed, 64)
		if err != nil {
			return 0
		}
		n = parsed
	case bool:
		if x {
			return 1
		}
		return 0
	default:
		return 0
	}
	if math.IsNaN(n) || math.IsInf(n, 0) || math.Trunc(n) != n || n < 1 || n > 65535 {
		return 0
	}
	return int(n)
}

// The canonical key order keeps config.json stable across saves.
var knownKeys = []string{"baseDir", "lanAccess", "pin", "port", "sessionSecret"}

// Save merges the given keys into the settings file.
func (s *Store) Save(next map[string]any) error {
	if err := os.MkdirAll(s.Dir, 0o755); err != nil {
		return err
	}
	merged := map[string]any{}
	for k, v := range s.raw {
		merged[k] = v
	}
	for k, v := range next {
		merged[k] = v
	}
	var buf bytes.Buffer
	buf.WriteByte('{')
	first := true
	write := func(key string) error {
		if _, ok := merged[key]; !ok {
			return nil
		}
		if !first {
			buf.WriteByte(',')
		}
		first = false
		buf.WriteString("\n  ")
		kb, err := marshalJSON(key)
		if err != nil {
			return err
		}
		buf.Write(kb)
		buf.WriteString(": ")
		vb, err := marshalJSON(merged[key])
		if err != nil {
			return err
		}
		buf.Write(vb)
		return nil
	}
	for _, key := range knownKeys {
		if err := write(key); err != nil {
			return err
		}
	}
	var rest []string
	for key := range merged {
		if !contains(knownKeys, key) {
			rest = append(rest, key)
		}
	}
	sort.Strings(rest)
	for _, key := range rest {
		if err := write(key); err != nil {
			return err
		}
	}
	if !first {
		buf.WriteByte('\n')
	}
	buf.WriteByte('}')
	data := buf.Bytes()
	if err := os.WriteFile(s.File, data, 0o666); err != nil {
		return err
	}
	s.raw = merged
	return nil
}

func contains(items []string, want string) bool {
	for _, s := range items {
		if s == want {
			return true
		}
	}
	return false
}

// marshalJSON encodes a value without HTML escaping, like JSON.stringify.
func marshalJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}
