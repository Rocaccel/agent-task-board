package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestReadBodySmall(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader("hello"))
	body, err := readBody(r)
	if err != nil {
		t.Fatalf("readBody: %v", err)
	}
	if body != "hello" {
		t.Errorf("got %q, want %q", body, "hello")
	}

	// Exactly at the cap is accepted.
	exact := strings.Repeat("a", MAX_BODY)
	r = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(exact))
	body, err = readBody(r)
	if err != nil {
		t.Fatalf("readBody at cap: %v", err)
	}
	if len(body) != MAX_BODY {
		t.Errorf("at cap: got %d bytes, want %d", len(body), MAX_BODY)
	}
}

func TestReadBodyOverLimit(t *testing.T) {
	big := strings.Repeat("a", MAX_BODY+1)
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(big))
	_, err := readBody(r)
	if err == nil {
		t.Fatal("expected 413 for body over the cap, got nil error")
	}
	he, ok := err.(*httpError)
	if !ok {
		t.Fatalf("expected *httpError, got %T (%v)", err, err)
	}
	if he.status != 413 {
		t.Errorf("got status %d, want 413", he.status)
	}
}

// stallBody serves data once (more than the cap) and then blocks until Close,
// simulating a client that stops sending after crossing the limit.
type stallBody struct {
	data   []byte
	off    int
	closed chan struct{}
	once   bool
}

func (b *stallBody) Read(p []byte) (int, error) {
	if b.off < len(b.data) {
		n := copy(p, b.data[b.off:])
		b.off += n
		return n, nil
	}
	<-b.closed
	return 0, io.ErrClosedPipe
}

func (b *stallBody) Close() error {
	if !b.once {
		b.once = true
		close(b.closed)
	}
	return nil
}

// TestReadBodyStallAfterLimit is slow by design: the stall timer is 10 s.
// It verifies the timer cuts off a client that stops sending after the cap.
func TestReadBodyStallAfterLimit(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/", nil)
	r.Body = &stallBody{data: []byte(strings.Repeat("a", MAX_BODY+1)), closed: make(chan struct{})}

	done := make(chan error, 1)
	start := time.Now()
	go func() {
		_, err := readBody(r)
		done <- err
	}()

	select {
	case err := <-done:
		he, ok := err.(*httpError)
		if !ok || he.status != 413 {
			t.Fatalf("expected 413, got %v", err)
		}
		// The cut-off must come from the 10 s stall timer, not sooner.
		if elapsed := time.Since(start); elapsed < 9*time.Second {
			t.Errorf("cut off after %v, want >= 9 s (stall timer)", elapsed)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("readBody did not cut off the stalled client within 20 s")
	}
}
