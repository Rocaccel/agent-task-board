// Package main — windowed entry point. Build with the `desktop` tag.

//go:build desktop

package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/desktop"
	"github.com/Rocaccel/agent-task-board-go/internal/server"
)

// run opens the connect window. The local server is started only when the
// user chooses "This computer" and no board is already answering.
func run(port int, baseDir string, headless, lan bool, connect string) error {
	runtime.LockOSThread()

	home, err := os.UserHomeDir()
	if err != nil {
		home = ""
	}
	logPath := filepath.Join(home, ".task-board", "task-board.log")
	server.SetLogFile(logPath)

	if headless {
		desktop.MessageBox("Task Board", "Use task-board-cli.exe for console mode.")
		os.Exit(1)
		return errors.New("headless is not supported in the windowed binary")
	}

	realPort := server.ResolvePort(port)
	localURL := fmt.Sprintf("http://127.0.0.1:%d/", realPort)

	app, err := server.New(server.Options{Port: port, BaseDir: baseDir, Lan: lan})
	if err != nil {
		desktop.MessageBox("Task Board", "Не удалось настроить сервер: "+err.Error())
		os.Exit(1)
		return err
	}

	localUp, _ := desktop.ProbeLocalURL(localURL, 2*time.Second)

	lastState, _ := desktop.LoadWindowState()
	lastAddress, _ := lastState["last"].(string)

	label := "Start local server"
	if localUp {
		label = "Open local board"
	}

	startupError := ""
	if connect != "" {
		url, err := desktop.NormalizeAddress(connect)
		if err != nil {
			startupError = err.Error()
		} else if ok, _ := desktop.ProbeRemote(url, 5*time.Second); !ok {
			startupError = "адрес не отвечает"
		} else {
			_ = desktop.SaveWindowState(map[string]any{"last": url})
			win, err := desktop.Open(desktop.Options{
				Title: "Task Board", Width: 1280, Height: 860,
				HTML: desktop.ConnectHTML(localURL, label, lastAddress, ""),
			})
			if err != nil {
				return err
			}
			win.Navigate(url)
			win.Run()
			return nil
		}
	}

	html := desktop.ConnectHTML(localURL, label, lastAddress, startupError)

	win, err := desktop.Open(desktop.Options{
		Title:  "Task Board",
		Width:  1280,
		Height: 860,
		HTML:   html,
	})
	if errors.Is(err, desktop.ErrNoRuntime) {
		desktop.MessageBox("Task Board", "Установите WebView2 Runtime от Microsoft.")
		os.Exit(1)
		return err
	}
	if err != nil {
		desktop.MessageBox("Task Board", "Не удалось открыть окно: "+err.Error())
		os.Exit(1)
		return err
	}

	owned := false

	win.Bind("connectLocal", func() (string, error) {
		if localUp {
			return localURL, nil
		}
		if owned {
			return "", errors.New("сервер уже запущен")
		}
		if _, err := app.Start(); err != nil {
			return "", err
		}
		owned = true
		localUp = true
		server.SetRestartArgs("--connect", localURL)
		return localURL, nil
	})

	win.Bind("connectRemote", func(address string) (string, error) {
		url, err := desktop.NormalizeAddress(address)
		if err != nil {
			return "", err
		}
		ok, _ := desktop.ProbeRemote(url, 5*time.Second)
		if !ok {
			return "", errors.New("адрес не отвечает")
		}
		_ = desktop.SaveWindowState(map[string]any{"last": url})
		return url, nil
	})

	win.Run()

	if owned {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = app.Shutdown(ctx)
	}
	return nil
}
