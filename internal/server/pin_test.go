package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testIP = "192.0.2.10"

func TestPinGateVerifySuccessClearsState(t *testing.T) {
	g := newPinGate("secret", "1234")

	for i := 0; i < pinMaxHits-1; i++ {
		if _, err := g.verify(testIP, "0000"); err == nil || err.status != 401 {
			t.Fatalf("priming failure %d: got %v, want 401", i+1, err)
		}
	}

	cookie, err := g.verify(testIP, "1234")
	if err != nil {
		t.Fatalf("correct PIN rejected: %v", err)
	}
	if cookie == "" {
		t.Fatal("expected a session cookie for the correct PIN")
	}

	if _, err := g.verify(testIP, "0000"); err == nil || err.status != 401 {
		t.Errorf("wrong PIN after clear: got %v, want 401", err)
	}
	if g.blocked(testIP) {
		t.Error("IP blocked after a single post-clear failure: success did not clear state")
	}
}

func TestPinGateWindowBlocksAfterFiveHits(t *testing.T) {
	g := newPinGate("secret", "1234")

	for i := 0; i < pinMaxHits; i++ {
		if _, err := g.verify(testIP, "0000"); err == nil || err.status != 401 {
			t.Fatalf("attempt %d: got %v, want 401", i+1, err)
		}
	}
	if !g.blocked(testIP) {
		t.Fatal("expected blocked after pinMaxHits hits in the window")
	}
	if _, err := g.verify(testIP, "1234"); err == nil || err.status != 429 {
		t.Errorf("correct PIN while window-blocked: got %v, want 429", err)
	}

	g.clear(testIP)
	if g.blocked(testIP) {
		t.Fatal("expected unblocked after clear")
	}
}

func TestPinGateLongBlockAfterTenFailures(t *testing.T) {
	g := newPinGate("secret", "1234")

	for i := 0; i < pinBlockAfter; i++ {
		g.recordFailure(testIP)
	}
	if !g.blocked(testIP) {
		t.Fatal("expected blocked after pinBlockAfter failures")
	}
	if _, err := g.verify(testIP, "1234"); err == nil || err.status != 429 {
		t.Errorf("correct PIN during long block: got %v, want 429", err)
	}

	if _, err := g.verify("192.0.2.11", "1234"); err != nil {
		t.Errorf("other IP with correct PIN rejected: %v", err)
	}
}

func TestPinHandlerCorrectPin(t *testing.T) {
	gate := newPinGate("secret", "1234")
	handler := makePinHandler(gate, &startup{port: 3000})

	post := func(pin string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/pin", strings.NewReader(`{"pin":"`+pin+`"}`))
		req.Host = "127.0.0.1:3000"
		req.RemoteAddr = testIP + ":12345"
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://127.0.0.1:3000")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	if rec := post("9999"); rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong PIN: got %d, want 401; body=%q", rec.Code, rec.Body.String())
	}
	rec := post("1234")
	if rec.Code != http.StatusOK {
		t.Fatalf("correct PIN: got %d, want 200; body=%q", rec.Code, rec.Body.String())
	}
	if cookie := rec.Header().Get("Set-Cookie"); !strings.HasPrefix(cookie, pinCookie+"=") {
		t.Fatalf("correct PIN: Set-Cookie = %q, want %s=...", cookie, pinCookie)
	}
	if body := rec.Body.String(); body != `{"ok":true}` {
		t.Fatalf("correct PIN: body = %q, want {\"ok\":true}", body)
	}
}
