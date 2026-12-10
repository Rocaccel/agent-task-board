package server

import "embed"

var frontend embed.FS

func asset(name string) ([]byte, error) {
	return frontend.ReadFile(name)
}
