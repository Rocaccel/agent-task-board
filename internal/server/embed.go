// Package server embeds the frontend assets so the Go binary is a single
// deployable file.
package server

import "embed"

//go:embed index.html app.js todo.css favicon.svg manifest.webmanifest icon-192.png icon-512.png
var frontend embed.FS

// asset returns the contents of an embedded frontend file.
func asset(name string) ([]byte, error) {
	return frontend.ReadFile(name)
}
