// Package desktop — WebView2 window on Windows.

//go:build windows && desktop

package desktop

import (
	"os"
	"path/filepath"
	"runtime"

	"github.com/jchv/go-webview2"
)

func Open(opts Options) (Window, error) {
	runtime.LockOSThread()
	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  webviewDataPath(),
		WindowOptions: webview2.WindowOptions{
			Title:  opts.Title,
			Width:  uint(opts.Width),
			Height: uint(opts.Height),
			IconId: 1, // icon resource id (embedded by scripts/build-release.ps1)
			Center: true,
		},
	})
	if w == nil {
		return nil, ErrNoRuntime
	}
	return &win{w: w}, nil
}

type win struct{ w webview2.WebView }

func (w *win) Run()          { w.w.Run() }
func (w *win) Close()        { w.w.Destroy() }
func (w *win) Navigate(url string) { w.w.Navigate(url) }
func (w *win) SetHtml(html string) { w.w.SetHtml(html) }
func (w *win) Bind(name string, fn any) error {
	return w.w.Bind(name, fn)
}

// webviewDataPath is %LOCALAPPDATA%\agent-task-board\webview2. A stable
// profile keeps cookies (for example the PIN cookie) across window restarts.
func webviewDataPath() string {
	dir := os.Getenv("LOCALAPPDATA")
	if dir == "" {
		dir = os.Getenv("USERPROFILE")
	}
	return filepath.Join(dir, "agent-task-board", "webview2")
}
