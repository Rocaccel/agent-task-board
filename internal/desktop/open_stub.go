// Package desktop — stub for platforms without a window yet.

//go:build !(windows && desktop)

package desktop

func Open(opts Options) (Window, error) {
	return nil, ErrUnsupported
}
