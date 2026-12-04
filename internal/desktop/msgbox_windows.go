// Package desktop — native error box on Windows. The windowed binary has no
// console, so a message box is the only way to report a startup failure.

//go:build windows

package desktop

import (
	"syscall"
	"unsafe"
)

// MessageBox shows a native OK dialog and returns when the user dismisses it.
func MessageBox(title, text string) {
	utf16Title, _ := syscall.UTF16FromString(title)
	utf16Text, _ := syscall.UTF16FromString(text)
	_, _, _ = syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(
		0,
		uintptr(unsafe.Pointer(&utf16Text[0])),
		uintptr(unsafe.Pointer(&utf16Title[0])),
		0x00000000, // MB_OK
	)
}
