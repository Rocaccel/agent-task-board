package server

import "embed"

//go:embed index.html app.js todo.css favicon.svg manifest.webmanifest icon-192.png icon-512.png
var frontend embed.FS

func asset(name string) ([]byte, error) {
	return frontend.ReadFile(name)
}
