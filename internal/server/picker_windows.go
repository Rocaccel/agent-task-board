package server

import (
	"errors"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"time"
	"unsafe"
)

const (
	bifReturnOnlyFsDirs     = 0x0001
	bifNewDialog            = 0x0040
	coInitApartmentThreaded = 2
	rpcEChangedMode         = -2147417850 // 0x80010106: COM already inited as MTA
	swpNoActivate           = 0x0010
	swpNoMoveNoSize         = 0x0003 // SWP_NOMOVE | SWP_NOSIZE
	swShow                  = 5
	dialogClass             = "#32770" // standard dialog window class
)

var (
	hwndTopMost = ^uintptr(0) // HWND_TOPMOST (-1)

	user32  = syscall.NewLazyDLL("user32.dll")
	shell32 = syscall.NewLazyDLL("shell32.dll")
	ole32   = syscall.NewLazyDLL("ole32.dll")

	procFindWindowExW         = user32.NewProc("FindWindowExW")
	procGetWindowThreadProcID = user32.NewProc("GetWindowThreadProcessId")
	procGetClassNameW         = user32.NewProc("GetClassNameW")
	procIsWindowVisible       = user32.NewProc("IsWindowVisible")
	procShowWindow            = user32.NewProc("ShowWindow")
	procSetForegroundWindow   = user32.NewProc("SetForegroundWindow")
	procBringWindowToTop      = user32.NewProc("BringWindowToTop")
	procSetWindowPos          = user32.NewProc("SetWindowPos")
	procCoInitializeEx        = ole32.NewProc("CoInitializeEx")
	procCoUninitialize        = ole32.NewProc("CoUninitialize")
	procCoTaskMemFree         = ole32.NewProc("CoTaskMemFree")
	procSHBrowseForFolderW    = shell32.NewProc("SHBrowseForFolderW")
	procSHGetPathFromIDListW  = shell32.NewProc("SHGetPathFromIDListW")
)

type browseInfoW struct {
	hwndOwner      uintptr
	pidlRoot       unsafe.Pointer
	pszDisplayName *uint16
	lpszTitle      *uint16
	ulFlags        uint32
	lpfn           uintptr
	lParam         uintptr
	iImage         int32
}

func pickFolderWindows() (string, error) {
	type result struct {
		path string
		err  error
	}
	done := make(chan result, 1)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		path, err := pickFolderWindowsOnThread()
		done <- result{path, err}
	}()
	r := <-done
	return r.path, r.err
}

func pickFolderWindowsOnThread() (string, error) {
	hr, _, _ := procCoInitializeEx.Call(0, coInitApartmentThreaded)
	switch int32(hr) {
	case 0, 1: // S_OK / S_FALSE: this call owns one CoUninitialize balance
		defer procCoUninitialize.Call()
	case rpcEChangedMode:
	default:
		return "", fmt.Errorf("folder picker: CoInitializeEx failed (0x%08x)", uint32(hr))
	}

	stop := make(chan struct{})
	pollerDone := make(chan struct{})
	defer func() {
		close(stop)
		<-pollerDone
	}()
	go func() {
		defer close(pollerDone)
		keepPickerVisible(stop)
	}()

	title, err := syscall.UTF16FromString("Choose projects folder")
	if err != nil {
		return "", err
	}
	info := browseInfoW{
		lpszTitle: &title[0],
		ulFlags:   bifReturnOnlyFsDirs | bifNewDialog,
	}
	pidl, _, _ := procSHBrowseForFolderW.Call(uintptr(unsafe.Pointer(&info)))
	if pidl == 0 {
		return "", nil // user cancelled
	}
	defer procCoTaskMemFree.Call(pidl)

	buf := make([]uint16, 2048)
	ok, _, _ := procSHGetPathFromIDListW.Call(pidl, uintptr(unsafe.Pointer(&buf[0])))
	if ok == 0 {
		return "", errors.New("folder picker: cannot read the chosen path")
	}
	return syscall.UTF16ToString(buf), nil
}

func keepPickerVisible(stop <-chan struct{}) {
	pid := uint32(os.Getpid())
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-ticker.C:
			liftPickerWindows(pid)
		}
	}
}

func liftPickerWindows(pid uint32) {
	var after uintptr
	for {
		hwnd, _, _ := procFindWindowExW.Call(0, after, 0, 0)
		if hwnd == 0 {
			return
		}
		after = hwnd
		var ownerPID uint32
		procGetWindowThreadProcID.Call(hwnd, uintptr(unsafe.Pointer(&ownerPID)))
		if ownerPID != pid {
			continue
		}
		var classBuf [64]uint16
		n, _, _ := procGetClassNameW.Call(hwnd, uintptr(unsafe.Pointer(&classBuf[0])), uintptr(len(classBuf)))
		if syscall.UTF16ToString(classBuf[:n]) != dialogClass {
			continue
		}
		if visible, _, _ := procIsWindowVisible.Call(hwnd); visible == 0 {
			procShowWindow.Call(hwnd, swShow)
		}
		procSetWindowPos.Call(hwnd, hwndTopMost, 0, 0, 0, 0, swpNoMoveNoSize|swpNoActivate)
		procBringWindowToTop.Call(hwnd)
		procSetForegroundWindow.Call(hwnd)
	}
}
