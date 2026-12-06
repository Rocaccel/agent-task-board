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

	// Four failures prime the hit window, one short of the block.
	for i := 0; i < pinMaxHits-1; i++ {
		if _, err := g.verify(testIP, "0000"); err == nil || err.status != 401 {
			t.Fatalf("priming failure %d: got %v, want 401", i+1, err)
		}
	}

	// A correct PIN succeeds and clears the accumulated state.
	cookie, err := g.verify(testIP, "1234")
	if err != nil {
		t.Fatalf("correct PIN rejected: %v", err)
	}
	if cookie == "" {
		t.Fatal("expected a session cookie for the correct PIN")
	}

	// One failure after the clear starts from zero: without the clear the
	// hit count would reach pinMaxHits and block the IP.
	if _, err := g.verify(testIP, "0000"); err == nil || err.status != 401 {
		t.Errorf("wrong PIN after clear: got %v, want 401", err)
	}
	if g.blocked(testIP) {
		t.Error("IP blocked after a single post-clear failure: success did not clear state")
	}
}

func TestPinGateWindowBlocksAfterFiveHits(t *testing.T) {
	g := newPinGate("secret", "1234")

	// Five wrong attempts inside the window: each is a 401.
	for i := 0; i < pinMaxHits; i++ {
		if _, err := g.verify(testIP, "0000"); err == nil || err.status != 401 {
			t.Fatalf("attempt %d: got %v, want 401", i+1, err)
		}
	}
	if !g.blocked(testIP) {
		t.Fatal("expected blocked after pinMaxHits hits in the window")
	}
	// The sixth attempt is refused before the PIN is even checked.
	if _, err := g.verify(testIP, "1234"); err == nil || err.status != 429 {
		t.Errorf("correct PIN while window-blocked: got %v, want 429", err)
	}

	// Clearing the state unblocks the IP.
	g.clear(testIP)
	if g.blocked(testIP) {
		t.Fatal("expected unblocked after clear")
	}
}

func TestPinGateLongBlockAfterTenFailures(t *testing.T) {
	g := newPinGate("secret", "1234")

	// Ten recorded failures trip the long block (blockedUntil), regardless of
	// the sliding hit window. recordFailure is called directly: through verify
	// the window blocks at pinMaxHits first, so ten failures never accumulate.
	for i := 0; i < pinBlockAfter; i++ {
		g.recordFailure(testIP)
	}
	if !g.blocked(testIP) {
		t.Fatal("expected blocked after pinBlockAfter failures")
	}
	if _, err := g.verify(testIP, "1234"); err == nil || err.status != 429 {
		t.Errorf("correct PIN during long block: got %v, want 429", err)
	}

	// Another IP is unaffected.
	if _, err := g.verify("192.0.2.11", "1234"); err != nil {
		t.Errorf("other IP with correct PIN rejected: %v", err)
	}
}

// TestPinHandlerCorrectPin exercises the full /api/pin handler: a correct
// PIN must answer 200 with a session cookie. Regression: the handler reused
// the error-interface variable for verify's *httpError result, so success
// became a typed-nil error and respondWithError panicked on it, closing the
// connection without a response.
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
