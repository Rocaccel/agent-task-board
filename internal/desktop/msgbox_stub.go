//go:build !windows

// Package desktop — fallback error box for platforms without a native dialog.
// stderr is the only channel there: the windowed entry point still reports
// startup failures when the desktop tag is built outside Windows.
package desktop

import (
	"fmt"
	"os"
)

// MessageBox prints the error instead of showing a native dialog.
func MessageBox(title, text string) {
	fmt.Fprintf(os.Stderr, "%s: %s\n", title, text)
}
