// Package server — file watcher for TODO.md changes.
//
// fsnotify watches each open project folder and debounces edits before
// broadcasting the new board to attached SSE clients.

package server

import (
	"path/filepath"
	"strings"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/todo"
	"github.com/fsnotify/fsnotify"
)

// debounceWait returns the trailing delay for a burst, capped at 250 ms past
// its first event: max(0, min(80, 250 - elapsed)).
func debounceWait(elapsed int64) time.Duration {
	wait := int64(sseDebounceMax) - elapsed
	if wait > sseDebounceMS {
		wait = sseDebounceMS
	}
	if wait < 0 {
		wait = 0
	}
	return time.Duration(wait) * time.Millisecond
}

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
	st.mu.Lock()
	st.watcher = &watcherHandle{watcher: watcher, folder: folder}
	st.watchRetries = 0
	st.mu.Unlock()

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
				now := time.Now().UnixMilli()
				st.mu.Lock()
				st.watchRetries = 0
				if st.firstEvent == 0 {
					st.firstEvent = now
				}
				wait := debounceWait(now - st.firstEvent)
				if st.timer != nil {
					st.timer.Stop()
				}
				st.timer = time.AfterFunc(wait, func() {
					notifyIfChanged(folder, st)
				})
				st.mu.Unlock()
			case err, ok := <-watcher.Errors:
				if !ok {
					return
				}
				// Close the dead watcher so its goroutine and OS handle do not
				// linger while the retry arms a fresh one.
				_ = watcher.Close()
				st.mu.Lock()
				if st.watcher != nil && st.watcher.watcher == watcher {
					st.watcher = nil
				}
				st.mu.Unlock()
				retryWatch(folder, st, err)
				return
			}
		}
	}()
}

// retryWatch re-arms a dead watcher a few times while clients remain.
func retryWatch(folder string, st *folderState, err error) {
	st.mu.Lock()
	clients := len(st.clients)
	retries := st.watchRetries
	st.mu.Unlock()
	logError("watch", folder+" "+err.Error())
	if clients == 0 || retries >= 5 {
		return
	}
	st.mu.Lock()
	st.watchRetries = retries + 1
	delay := 250 * time.Duration(st.watchRetries) * time.Millisecond
	if st.timer != nil {
		st.timer.Stop()
	}
	st.timer = time.AfterFunc(delay, func() {
		if lookupFolder(folder) == st {
			startWatch(folder, st)
		}
	})
	st.mu.Unlock()
}

// notifyIfChanged re-reads the file and broadcasts when content changed.
func notifyIfChanged(folder string, st *folderState) {
	if lookupFolder(folder) != st {
		return // released while the event was queued
	}
	// Sequence guard: if a newer read starts while this one is in flight, the
	// older snapshot must not overwrite lastContent or push a stale board.
	st.mu.Lock()
	st.notifySeq++
	seq := st.notifySeq
	st.mu.Unlock()

	content, err := todo.ReadTodo(folder)
	if err != nil {
		st.mu.Lock()
		if seq != st.notifySeq {
			st.mu.Unlock()
			return
		}
		retries := st.retries
		if retries < 5 {
			st.retries = retries + 1
			if st.timer != nil {
				st.timer.Stop()
			}
			st.timer = time.AfterFunc(100*time.Millisecond, func() {
				notifyIfChanged(folder, st)
			})
		}
		st.mu.Unlock()
		return
	}
	st.mu.Lock()
	if seq != st.notifySeq {
		st.mu.Unlock()
		return
	}
	st.retries = 0
	st.firstEvent = 0
	last := st.lastContent
	if content != nil {
		st.lastContent = *content
	} else {
		st.lastContent = ""
	}
	st.mu.Unlock()
	if content != nil && *content == last {
		return
	}
	if content == nil && last == "" {
		return
	}
	board, err := todo.ReadBoard(folder)
	if err != nil {
		logError("notifyIfChanged", "build board: "+err.Error())
		return
	}
	broadcast(st, board)
}
