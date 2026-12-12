package server

import (
	"crypto/sha1"
	"embed"
	"encoding/hex"
)

//go:embed index.html app.js todo.css favicon.svg manifest.webmanifest icon-192.png icon-512.png
var frontend embed.FS

var assetCache = map[string][]byte{}
var assetETag = map[string]string{}

func init() {
	for _, entry := range staticRoutes {
		data, err := frontend.ReadFile(entry.file)
		if err != nil {
			continue
		}
		assetCache[entry.file] = data
		sum := sha1.Sum(data)
		assetETag[entry.file] = `"` + hex.EncodeToString(sum[:]) + `"`
	}
}

func asset(name string) ([]byte, error) {
	if data, ok := assetCache[name]; ok {
		return data, nil
	}
	return frontend.ReadFile(name)
}
