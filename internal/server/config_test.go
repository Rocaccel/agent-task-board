package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Rocaccel/agent-task-board-go/internal/config"
)

// TestConfigSaveWithoutLanAccessKeepsSavedValue covers a settings save that
// omits lanAccess (the System tab's restart save sends no LAN field) after
// the user already saved lanAccess=false. The running server still reports
// true until the restart applies the change, so an omitted field must keep
// the saved config value instead of overwriting it with the running one.
func TestConfigSaveWithoutLanAccessKeepsSavedValue(t *testing.T) {
	projects := t.TempDir()
	cfgDir := t.TempDir()
	store := &config.Store{Dir: cfgDir, File: cfgDir + "/config.json"}
	if err := store.Save(map[string]any{"lanAccess": true}); err != nil {
		t.Fatalf("seed config: %v", err)
	}
	s := &startup{
		cfg:           store,
		baseDir:       projects,
		port:          3000,
		lanAccess:     true,
		sessionSecret: "secret",
	}
	handler := makeConfigHandler(newPinGate("secret", "0000"), s)

	post := func(payload map[string]any) map[string]any {
		t.Helper()
		body, err := json.Marshal(payload)
		if err != nil {
			t.Fatalf("marshal payload: %v", err)
		}
		req := httptest.NewRequest(http.MethodPost, "/api/config", strings.NewReader(string(body)))
		req.Host = "127.0.0.1:3000"
		req.RemoteAddr = "127.0.0.1:54321"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:3000")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /api/config: got %d, want 200; body=%q", rec.Code, rec.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatalf("decode response %q: %v", rec.Body.String(), err)
		}
		return out
	}

	// The user unchecks LAN access and saves. The change is pending until
	// the server restarts, so the running value stays true for now.
	saved := post(map[string]any{"baseDir": projects, "lanAccess": false})
	if saved["lanAccess"] != false {
		t.Fatalf("first save: got lanAccess=%v, want false", saved["lanAccess"])
	}
	if store.LanAccess() != false {
		t.Fatalf("saved config: got lanAccess=%v, want false", store.LanAccess())
	}

	// A later save without the LAN field (for example the restart button
	// saving from the System tab) must not revert the saved false.
	again := post(map[string]any{"baseDir": projects})
	if again["lanAccess"] != false {
		t.Errorf("save without lanAccess: got lanAccess=%v, want saved false", again["lanAccess"])
	}
	if again["restartRequired"] != true {
		t.Errorf("save without lanAccess: got restartRequired=%v, want true (saved false differs from running true)", again["restartRequired"])
	}
	if store.LanAccess() != false {
		t.Errorf("config after save without lanAccess: got %v, want false", store.LanAccess())
	}
}
