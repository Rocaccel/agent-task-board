// Package server — open browser on Windows.
//
// Uses rundll32 url.dll,FileProtocolHandler to open a URL in the default browser.
// This is a simple, cross-process call that avoids spawning a new process and
// keeps the console window visible (the server's console).
package server

import (
	"os/exec"
)

// openBrowser opens the given URL in the default browser.
// On Windows this uses rundll32 url.dll,FileProtocolHandler.
func openBrowser(url string) error {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	return cmd.Start()
}
