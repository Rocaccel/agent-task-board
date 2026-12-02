// Package server — SSE hub and folder watcher.
//
// SSE pushes board updates to attached clients; fsnotify watches TODO.md
// and debounces changes before broadcasting.

package server

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/todo"
	"github.com/fsnotify/fsnotify"
)

// watcherHandle wraps an fsnotify watcher so it can be closed and tested.
type watcherHandle struct {
	watcher *fsnotify.Watcher
	folder  string
}

func (h *watcherHandle) close() {
	if h.watcher != nil {
		_ = h.watcher.Close()
	}
}

// ---------- folder state ----------

func stateForFolder(folder string) *folderState {
	statesMu.Lock()
	defer statesMu.Unlock()
	st := states[folder]
	if st == nil {
		st = &folderState{clients: make(map[http.ResponseWriter]bool)}
		states[folder] = st
		startWatch(folder, st)
	}
	return st
}

func releaseFolder(folder string) {
	statesMu.Lock()
	defer statesMu.Unlock()
	st := states[folder]
	if st == nil {
		return
	}
	if st.timer != nil {
		st.timer.Stop()
	}
	if st.watcher != nil {
		st.watcher.close()
	}
	delete(states, folder)
}

// ---------- SSE ----------

const (
	ssePingInterval = 25 * time.Second
	sseDebounceMS   = 80
	sseDebounceMax  = 250
)

// checkRequired enforces the PIN gate for a request that reached the API.
func (g *pinGate) checkRequired(r *http.Request) error {
	ip := remoteAddr(r)
	hasSession := g.hasSession(r.Header.Get("Cookie"))
	if g.required(ip, hasSession) {
		return &httpError{401, "PIN required"}
	}
	return nil
}

// broadcast sends a board event to every client of a folder.
func broadcast(st *folderState, board *todo.Board) {
	payload, err := json.Marshal(map[string]any{"type": "board", "board": board})
	if err != nil {
		logError("sse", "marshal board: "+err.Error())
		return
	}
	data := "data: " + string(payload) + "\n\n"
	for client := range st.clients {
		writeSSE(client, data)
		if flusher, ok := client.(http.Flusher); ok {
			flusher.Flush()
		}
	}
}

// writeSSE writes an SSE chunk to a client. A failed write marks the client
// dead so the connection can be reaped.
func writeSSE(w http.ResponseWriter, text string) {
	if _, err := w.Write([]byte(text)); err != nil {
		// The client is gone; the close handler will clean up.
	}
}

// makeSSEHandler opens an SSE stream for a project folder.
func makeSSEHandler(gate *pinGate, s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodGet {
			return &httpError{405, "method not allowed"}
		}
		if err := assertOrigin(r, s.port); err != nil {
			return err
		}
		if err := gate.checkRequired(r); err != nil {
			return err
		}
		projectName := r.URL.Query().Get("project")
		folder, err := requireProject(s.baseDir, s.globalPath, projectName, false)
		if err != nil {
			return err
		}
		sseClientsMu.Lock()
		if sseClients >= maxSSEClients {
			sseClientsMu.Unlock()
			return &httpError{503, "too many live connections"}
		}
		sseClientsMu.Unlock()

		board, err := todo.ReadBoard(folder)
		if err != nil {
			return err
		}

		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)

		flusher, _ := w.(http.Flusher)
		writeSSE(w, ": connected\n\n")
		writeSSE(w, "data: "+mustJSON(map[string]any{"type": "board", "board": board})+"\n\n")
		if flusher != nil {
			flusher.Flush()
		}

		st := stateForFolder(folder)
		st.clients[w] = true
		sseClientsMu.Lock()
		sseClients++
		sseClientsMu.Unlock()

		closed := false
		var mu sync.Mutex
		cleanup := func() {
			mu.Lock()
			defer mu.Unlock()
			if closed {
				return
			}
			closed = true
			sseClientsMu.Lock()
			sseClients--
			sseClientsMu.Unlock()
			delete(st.clients, w)
			if len(st.clients) == 0 {
				releaseFolder(folder)
			}
		}

		// Ping loop: keep the connection alive until the context is done.
		done := r.Context().Done()
		pingTicker := time.NewTicker(ssePingInterval)
		defer pingTicker.Stop()
		for {
			select {
			case <-done:
				cleanup()
				return nil
			case <-pingTicker.C:
				writeSSE(w, ": ping\n\n")
				if flusher != nil {
					flusher.Flush()
				}
			}
		}
	}
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(b)
}
