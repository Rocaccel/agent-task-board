
package server

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/todo"
	"github.com/fsnotify/fsnotify"
)

type watcherHandle struct {
	watcher *fsnotify.Watcher
	folder  string
}

func (h *watcherHandle) close() {
	if h.watcher != nil {
		_ = h.watcher.Close()
	}
}


func attachClient(folder string, c *sseClient) *folderState {
	statesMu.Lock()
	st := states[folder]
	created := false
	if st == nil {
		st = &folderState{clients: make(map[*sseClient]bool)}
		states[folder] = st
		stateOrder = append(stateOrder, folder)
		created = true
	}
	st.mu.Lock()
	st.clients[c] = true
	st.mu.Unlock()
	statesMu.Unlock()
	if created {
		startWatch(folder, st)
		if lookupFolder(folder) != st {
			st.close()
		}
	}
	return st
}

func lookupFolder(folder string) *folderState {
	statesMu.RLock()
	st := states[folder]
	statesMu.RUnlock()
	return st
}

func removeStateOrder(folder string) {
	for i, f := range stateOrder {
		if f == folder {
			stateOrder = append(stateOrder[:i], stateOrder[i+1:]...)
			return
		}
	}
}

func releaseFolder(folder string) {
	statesMu.Lock()
	st := states[folder]
	delete(states, folder)
	removeStateOrder(folder)
	statesMu.Unlock()
	if st != nil {
		st.close()
	}
}

func (st *folderState) close() {
	st.mu.Lock()
	defer st.mu.Unlock()
	if st.timer != nil {
		st.timer.Stop()
	}
	if st.watcher != nil {
		st.watcher.close()
		st.watcher = nil
	}
}

func removeClient(folder string, st *folderState, c *sseClient) {
	statesMu.Lock()
	st.mu.Lock()
	delete(st.clients, c)
	empty := len(st.clients) == 0
	st.mu.Unlock()
	if empty && states[folder] == st {
		delete(states, folder)
		removeStateOrder(folder)
	}
	statesMu.Unlock()
	c.mu.Lock()
	c.dead = true
	c.mu.Unlock()
	if empty {
		st.close()
	}
}


const (
	ssePingInterval = 25 * time.Second
	sseDebounceMS   = 80
	sseDebounceMax  = 250
)

func (g *pinGate) checkRequired(r *http.Request) error {
	ip := remoteAddr(r)
	hasSession := g.hasSession(r.Header.Get("Cookie"))
	if g.required(ip, hasSession) {
		return &httpError{401, "PIN required"}
	}
	return nil
}

func broadcast(st *folderState, board *todo.Board) {
	payload, err := json.Marshal(map[string]any{"type": "board", "board": board})
	if err != nil {
		logError("sse", "marshal board: "+err.Error())
		return
	}
	data := "data: " + string(payload) + "\n\n"
	st.mu.Lock()
	clients := make([]*sseClient, 0, len(st.clients))
	for client := range st.clients {
		clients = append(clients, client)
	}
	st.mu.Unlock()
	for _, client := range clients {
		client.write(data)
	}
}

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
		if float64(sseClients) >= maxSSEClients {
			sseClientsMu.Unlock()
			return &httpError{503, "too many live connections"}
		}
		sseClients++
		sseClientsMu.Unlock()

		board, err := todo.ReadBoard(folder)
		if err != nil {
			sseClientsMu.Lock()
			sseClients--
			sseClientsMu.Unlock()
			return err
		}

		w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")
		w.Header().Set("X-Accel-Buffering", "no")
		w.WriteHeader(http.StatusOK)

		client := &sseClient{w: w}
		client.write(": connected\n\n")

		st := attachClient(folder, client)
		client.write("data: " + mustJSON(map[string]any{"type": "board", "board": board}) + "\n\n")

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
			removeClient(folder, st, client)
		}

		done := r.Context().Done()
		pingTicker := time.NewTicker(ssePingInterval)
		defer pingTicker.Stop()
		for {
			select {
			case <-done:
				cleanup()
				return nil
			case <-pingTicker.C:
				if !client.write(": ping\n\n") {
					cleanup()
					return nil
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
