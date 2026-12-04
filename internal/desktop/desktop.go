// Package desktop — the window that hosts the board frontend. The window
// implementation lives behind this interface so Linux and macOS can be added
// later without touching callers.
package desktop

// Window is one application window. Run blocks until the window is closed.
type Window interface {
	Run()
	Close()
	Navigate(url string)
	SetHtml(html string)
	Bind(name string, fn any) error
}

// Options describes a window to open.
type Options struct {
	Title  string
	Width  int
	Height int
}
