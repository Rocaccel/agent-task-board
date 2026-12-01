// Package server — file watcher for TODO.md changes.
//
// fsnotify watches each open project folder and debounces edits before
// broadcasting the new board to attached SSE clients.

package server

import (
	"log"
	"path/filepath"
	"strings"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/todo"
	"github.com/fsnotify/fsnotify"
)

// startWatch arms an fsnotify watcher on a folder. Drive roots are never
// watched: they fire on every disk write.
func startWatch(folder string, st *folderState) {
	if filepath.Clean(folder) == filepath.VolumeName(folder)+string(filepath.Separator) {
		return
	}
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		retryWatch(folder, st, err)
		return
	}
	if err := watcher.Add(folder); err != nil {
		_ = watcher.Close()
		retryWatch(folder, st, err)
		return
	}
	st.watcher = &watcherHandle{watcher: watcher, folder: folder}
	st.watchRetries = 0

	go func() {
		for {
			select {
			case event, ok := <-watcher.Events:
				if !ok {
					return
				}
				if !strings.HasSuffix(event.Name, filepath.Base(todo.FileNames[0])) {
					continue
				}
				st.watchRetries = 0
				now := time.Now().UnixMilli()
				if st.firstEvent == 0 {
					st.firstEvent = now
				}
				// Trailing debounce, capped at 250 ms past the first event.
				wait := int64(sseDebounceMS)
				if elapsed := now - st.firstEvent; elapsed < sseDebounceMax {
					wait = sseDebounceMax - elapsed
					if wait < sseDebounceMS {
						wait = sseDebounceMS
					}
				}
				if st.timer != nil {
					st.timer.Stop()
				}
				st.timer = time.AfterFunc(time.Duration(wait)*time.Millisecond, func() {
					notifyIfChanged(folder, st)
				})
			case err, ok := <-watcher.Errors:
				if !ok {
					return
				}
				retryWatch(folder, st, err)
			}
		}
	}()
}

// retryWatch re-arms a dead watcher a few times while clients remain.
func retryWatch(folder string, st *folderState, err error) {
	st.watcher = nil
	logError("watch", folder+" "+err.Error())
	statesMu.RLock()
	clients := len(st.clients)
	retries := st.watchRetries
	statesMu.RUnlock()
	if clients == 0 || retries >= 5 {
		return
	}
	statesMu.Lock()
	st.watchRetries = retries + 1
	statesMu.Unlock()
	delay := 250 * time.Duration(st.watchRetries) * time.Millisecond
	if st.timer != nil {
		st.timer.Stop()
	}
	st.timer = time.AfterFunc(delay, func() {
		statesMu.RLock()
		current := states[folder] == st
		statesMu.RUnlock()
		if current {
			startWatch(folder, st)
		}
	})
}

// notifyIfChanged re-reads the file and broadcasts when content changed.
func notifyIfChanged(folder string, st *folderState) {
	statesMu.RLock()
	current := states[folder] == st
	statesMu.RUnlock()
	if !current {
		return
	}
	content, err := todo.ReadTodo(folder)
	if err != nil {
		log.Printf("notifyIfChanged: %v", err)
		statesMu.Lock()
		retries := st.retries
		statesMu.Unlock()
		if retries < 5 {
			statesMu.Lock()
			st.retries = retries + 1
			statesMu.Unlock()
			if st.timer != nil {
				st.timer.Stop()
			}
			st.timer = time.AfterFunc(100*time.Millisecond, func() {
				notifyIfChanged(folder, st)
			})
		}
		return
	}
	statesMu.Lock()
	st.retries = 0
	st.firstEvent = 0
	statesMu.Unlock()
	if content != nil && *content == st.lastContent {
		return
	}
	if content == nil && st.lastContent == "" {
		return
	}
	st.lastContent = ""
	if content != nil {
		st.lastContent = *content
	}
	board, err := todo.ReadBoard(folder)
	if err != nil {
		logError("notifyIfChanged", "build board: "+err.Error())
		return
	}
	broadcast(st, board)
}


