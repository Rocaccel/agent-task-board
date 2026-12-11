package server

import (
	"strings"
	"testing"
	"time"
)

func TestLanUrlsUsesLanAddresses(t *testing.T) {
	want := lanAddresses()
	start := time.Now()
	got := lanUrls(3000)
	elapsed := time.Since(start)

	wantURLs := 0
	for _, ip := range want {
		if showableIP(ip) {
			wantURLs++
		}
	}
	if len(got) != wantURLs {
		t.Fatalf("lanUrls returned %d urls, want %d", len(got), wantURLs)
	}
	for _, u := range got {
		if !strings.HasPrefix(u, "http://") || !strings.HasSuffix(u, ":3000/") {
			t.Fatalf("unexpected url format: %s", u)
		}
	}
	t.Logf("lanUrls: %v for %d urls", elapsed, len(got))
}
