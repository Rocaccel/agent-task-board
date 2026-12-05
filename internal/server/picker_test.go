package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// The folder dialog opens on the server machine's desktop, so a remote
// client must be refused before any dialog is attempted.
func TestPickFolderRejectsRemote(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/pick-folder", nil)
	req.RemoteAddr = "192.168.1.44:51234"
	rec := httptest.NewRecorder()

	makePickFolderHandler().ServeHTTP(rec, req)

	if rec.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, http.StatusForbidden, rec.Body.String())
	}
}

// A non-GET request is refused without opening a dialog.
func TestPickFolderRejectsNonGet(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/pick-folder", nil)
	req.RemoteAddr = "127.0.0.1:51234"
	rec := httptest.NewRecorder()

	makePickFolderHandler().ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d; body=%s", rec.Code, http.StatusMethodNotAllowed, rec.Body.String())
	}
}
