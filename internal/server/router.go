// Package server provides the HTTP router for the Task Board.
package server

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/config"
	"github.com/Rocaccel/agent-task-board-go/internal/todo"
)

// ---------- request pipeline ----------

type handlerFunc func(w http.ResponseWriter, r *http.Request) error

func (h handlerFunc) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := h(w, r); err != nil {
		respondWithError(w, r, err)
	}
}

func respondWithError(w http.ResponseWriter, r *http.Request, err error) {
	if he, ok := err.(*httpError); ok {
		logHttp(r, he)
		sendJSON(w, he.status, map[string]string{"error": he.message})
		return
	}
	var heTodo interface {
		StatusCode() int
		Error() string
	}
	if errors.As(err, &heTodo) {
		logHttp(r, &httpError{heTodo.StatusCode(), heTodo.Error()})
		sendJSON(w, heTodo.StatusCode(), map[string]string{"error": heTodo.Error()})
		return
	}
	logError("http", "500 "+r.Method+" "+r.URL.String()+" "+err.Error())
	if w.Header().Get("Content-Type") != "" {
		io.WriteString(w, err.Error())
		return
	}
	sendJSON(w, 500, map[string]string{"error": "internal error"})
}

func sendJSON(w http.ResponseWriter, status int, v any) error {
	body, err := json.Marshal(v)
	if err != nil {
		return err
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_, err = w.Write(body)
	return err
}

// assertLocalHost applies the Host guard to every request.
func assertLocalHost(r *http.Request, port int) error {
	if !isAllowedHost(r.Host, port) {
		return &httpError{400, "invalid host"}
	}
	return nil
}

// assertOrigin applies the Origin guard. A missing Origin passes.
func assertOrigin(r *http.Request, port int) error {
	vals, present := r.Header["Origin"]
	if !present {
		return nil
	}
	origin := ""
	if len(vals) > 0 {
		origin = vals[0]
	}
	if !isAllowedOrigin(origin, port) {
		return &httpError{403, "cross-origin requests are not allowed"}
	}
	return nil
}

// assertMutationRequest guards state-changing requests: Origin then JSON
// content type.
func assertMutationRequest(r *http.Request, port int) error {
	if err := assertOrigin(r, port); err != nil {
		return err
	}
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		return &httpError{415, "Content-Type: application/json required"}
	}
	return nil
}

// readBody reads a request body with a 1e6-byte cap. A client that crosses
// the cap and then stops sending is cut off 10 s after crossing it (the stall
// timer starts at the crossing, not from the first byte).
func readBody(r *http.Request) (string, error) {
	var size int64
	var chunks [][]byte
	var stall *time.Timer
	done := make(chan struct{})

	go func() {
		defer close(done)
		buf := make([]byte, 32768)
		for {
			n, err := r.Body.Read(buf)
			if n > 0 {
				size += int64(n)
				if size > MAX_BODY {
					if stall == nil {
						stall = time.AfterFunc(10*time.Second, func() {
							logError("stall", "client stopped sending after the body limit: "+r.URL.String())
							r.Body.Close()
						})
					}
					continue
				}
				chunks = append(chunks, append([]byte(nil), buf[:n]...))
			}
			if err != nil {
				if err != io.EOF {
					logError("http", "read body: "+err.Error())
				}
				return
			}
		}
	}()

	<-done
	if stall != nil {
		stall.Stop()
	}

	if size > MAX_BODY {
		return "", &httpError{413, "body too large"}
	}

	var b strings.Builder
	for _, c := range chunks {
		b.Write(c)
	}
	return b.String(), nil
}

// readJsonBody parses a JSON body; empty body is {}. A JSON null returns a
// nil map: callers that read a field must turn that into an internal error.
func readJsonBody(r *http.Request) (map[string]any, error) {
	body, err := readBody(r)
	if err != nil {
		return nil, err
	}
	if body == "" {
		return map[string]any{}, nil
	}
	var v any
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		return nil, &httpError{400, "invalid JSON body"}
	}
	if v == nil {
		return nil, nil
	}
	if m, ok := v.(map[string]any); ok {
		return m, nil
	}
	// Arrays, strings and numbers have no fields: this is the same as an
	// empty object here.
	return map[string]any{}, nil
}

// ---------- /api/pin ----------

func makePinHandler(gate *pinGate, s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodPost {
			return &httpError{405, "method not allowed"}
		}
		if err := assertMutationRequest(r, s.port); err != nil {
			return err
		}
		body, err := readJsonBody(r)
		if err != nil {
			return err
		}
		if body == nil {
			return errNullBody
		}
		if gate.currentPin() == "0000" {
			return &httpError{400, "PIN is not set"}
		}
		ip := remoteAddr(r)
		given := ""
		if v, ok := body["pin"].(string); ok {
			given = strings.TrimSpace(v)
		}
		cookie, verr := gate.verify(ip, given)
		if verr != nil {
			return verr
		}
		w.Header().Set("Set-Cookie", cookie)
		return sendJSON(w, 200, map[string]bool{"ok": true})
	}
}

// ---------- /api/projects ----------

func makeProjectsHandler(s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		switch r.Method {
		case http.MethodGet:
			if err := assertOrigin(r, s.port); err != nil {
				return err
			}
			projects, err := listProjects(s.baseDir)
			if err != nil {
				return err
			}
			return sendJSON(w, 200, projects)
		case http.MethodPost:
			if err := assertMutationRequest(r, s.port); err != nil {
				return err
			}
			body, err := readJsonBody(r)
			if err != nil {
				return err
			}
			if body == nil {
				return errNullBody
			}
			return createProject(w, s.baseDir, s.globalPath, body)
		case http.MethodDelete:
			if err := assertMutationRequest(r, s.port); err != nil {
				return err
			}
			body, err := readJsonBody(r)
			if err != nil {
				return err
			}
			if body == nil {
				return errNullBody
			}
			return deleteProject(w, s.baseDir, s.globalPath, body)
		default:
			return &httpError{405, "method not allowed"}
		}
	}
}

func listProjects(baseDir string) (map[string]any, error) {
	entries, err := os.ReadDir(baseDir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return map[string]any{"projects": []any{}}, nil
		}
		return nil, &httpError{403, "cannot read projects directory (" + osErrCode(err) + ")"}
	}
	type project struct {
		Name     string `json:"name"`
		Path     string `json:"path"`
		IsGlobal bool   `json:"isGlobal"`
	}
	var list []project
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		list = append(list, project{
			Name:     e.Name(),
			Path:     filepath.Join(baseDir, e.Name()),
			IsGlobal: e.Name() == "global",
		})
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].IsGlobal {
			return true
		}
		if list[j].IsGlobal {
			return false
		}
		return naturalLess(list[i].Name, list[j].Name)
	})
	out := make([]any, len(list))
	for i, p := range list {
		out[i] = p
	}
	return map[string]any{"projects": out}, nil
}

func createProject(w http.ResponseWriter, baseDir, globalPath string, body map[string]any) error {
	name := ""
	if v, ok := body["name"].(string); ok {
		name = strings.TrimSpace(v)
	}
	if name == "" {
		return &httpError{400, "project name required"}
	}
	if !projectNameRe.MatchString(name) {
		return &httpError{400, "invalid project name: only letters, digits, dash, underscore allowed"}
	}
	if isGlobalProject(baseDir, globalPath, name) {
		return &httpError{400, "reserved project name"}
	}
	p, err := projectPath(baseDir, name)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(p, 0o755); err != nil {
		return err
	}
	todoPath := filepath.Join(p, todo.FileNames[0])
	if _, err := os.Stat(todoPath); err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if err := os.WriteFile(todoPath, []byte(todo.CanonicalText()), 0o666); err != nil {
			return err
		}
	}
	return sendJSON(w, 200, map[string]any{"name": name, "path": p})
}

func deleteProject(w http.ResponseWriter, baseDir, globalPath string, body map[string]any) error {
	name := ""
	if v, ok := body["name"].(string); ok {
		name = strings.TrimSpace(v)
	}
	if name == "" {
		return &httpError{400, "project name required"}
	}
	p, err := projectPath(baseDir, name)
	if err != nil {
		return err
	}
	if isGlobalProject(baseDir, globalPath, name) {
		return &httpError{400, "cannot delete the global project"}
	}
	if err := assertProjectDirectory(p, baseDir); err != nil {
		return err
	}
	releaseFolder(p)
	if err := os.RemoveAll(p); err != nil {
		return err
	}
	return sendJSON(w, 200, map[string]any{"name": name, "deleted": true})
}

// ---------- /api/board ----------

func makeBoardHandler(gate *pinGate, s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method == http.MethodGet {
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
			board, err := todo.ReadBoard(folder)
			if err != nil {
				return err
			}
			return sendJSON(w, 200, board)
		}
		if r.Method == http.MethodPost {
			if err := assertMutationRequest(r, s.port); err != nil {
				return err
			}
			if err := gate.checkRequired(r); err != nil {
				return err
			}
			body, err := readJsonBody(r)
			if err != nil {
				return err
			}
			if body == nil {
				return errNullBody
			}
			projectName := ""
			if v, ok := body["project"].(string); ok {
				projectName = v
			}
			folder, err := requireProject(s.baseDir, s.globalPath, projectName, false)
			if err != nil {
				return err
			}
			board, status, err := mutateWithStale(s.baseDir, s.globalPath, folder, body)
			if err != nil {
				if status == 409 {
					logHttp(r, &httpError{409, "stale board"})
					current, rErr := todo.ReadBoard(folder)
					if rErr != nil {
						return rErr
					}
					return sendJSON(w, 409, map[string]any{"error": "stale board", "board": current})
				}
				return err
			}
			return sendJSON(w, 200, board)
		}
		return &httpError{405, "method not allowed"}
	}
}

func mutateWithStale(baseDir, globalPath, folder string, body map[string]any) (*todo.Board, int, error) {
	text, board, err := todo.Mutate(folder, body)
	if err != nil {
		var he interface{ StatusCode() int }
		if errors.As(err, &he) && he.StatusCode() == 409 {
			return nil, 409, err
		}
		return nil, 0, err
	}
	st := lookupFolder(folder)
	if st == nil {
		return board, 0, nil
	}
	st.mu.Lock()
	st.lastContent = text
	st.mu.Unlock()
	broadcast(st, board)
	return board, 0, nil
}

// ---------- /api/config ----------

func makeConfigHandler(gate *pinGate, s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method == http.MethodGet {
			if err := assertOrigin(r, s.port); err != nil {
				return err
			}
			if err := gate.checkRequired(r); err != nil {
				return err
			}
			savedPort := savedPort(s)
			return sendJSON(w, 200, map[string]any{
				"baseDir":     s.baseDir,
				"lanAccess":   s.lanAccess,
				"autoStart":   s.autoStart,
				"pin":         gate.currentPin(),
				"port":        s.port,
				"savedPort":   savedPort,
				"portFromEnv": s.portFromEnv,
				"portLocked":  s.portLocked(),
				"lanUrls":     lanUrls(s.port),
				"bootId":      bootID,
				"remote":      !isLoopbackIP(remoteAddr(r)),
				"version":     s.version,
			})
		}
		if r.Method == http.MethodPost {
			if err := assertMutationRequest(r, s.port); err != nil {
				return err
			}
			if !isLoopbackIP(remoteAddr(r)) {
				return &httpError{403, "server settings cannot be changed from a remote device"}
			}
			body, err := readJsonBody(r)
			if err != nil {
				return err
			}
			if body == nil {
				return errNullBody
			}
			dir := ""
			if v, ok := body["baseDir"].(string); ok {
				dir = strings.TrimSpace(v)
			}
			if dir == "" {
				return &httpError{400, "baseDir required"}
			}
			// An omitted lanAccess keeps the saved value, not the running
			// one: a saved change is still pending until the restart, so
			// s.lanAccess can differ from the config the restart will read.
			lanAccess := s.cfg.LanAccess()
			if v, ok := body["lanAccess"]; ok {
				if _, isBool := v.(bool); !isBool {
					return &httpError{400, "lanAccess must be true or false"}
				}
				lanAccess = v.(bool)
			}
			autoStart := s.cfg.AutoStart()
			if v, ok := body["autoStart"]; ok {
				if _, isBool := v.(bool); !isBool {
					return &httpError{400, "autoStart must be true or false"}
				}
				autoStart = v.(bool)
			}
			pin := gate.currentPin()
			if raw, ok := body["pin"]; ok {
				v, isString := raw.(string)
				if !isString || !config.IsFourDigits(strings.TrimSpace(v)) {
					return &httpError{400, "pin must be 4 digits"}
				}
				pin = strings.TrimSpace(v)
			}
			port := s.portFromCfg
			if port == 0 {
				port = s.port
			}
			if raw, ok := body["port"]; ok {
				f, isNum := raw.(float64)
				if !isNum || f != math.Trunc(f) || f < 1 || f > 65535 {
					return &httpError{400, "port must be an integer from 1 to 65535"}
				}
				port = int(f)
			}
			resolved := s.cfg.Expand(dir)
			absDir, err := filepath.Abs(resolved)
			if err != nil {
				return err
			}
			st, err := os.Lstat(absDir)
			if err != nil {
				return &httpError{400, "baseDir not found or not writable: " + osErrCode(err)}
			}
			if !st.IsDir() {
				return &httpError{400, "baseDir must be a directory"}
			}
			probe := filepath.Join(absDir, ".tb-write-test")
			if err := os.WriteFile(probe, []byte("x"), 0o666); err != nil {
				return &httpError{400, "baseDir not found or not writable: " + osErrCode(err)}
			}
			_ = os.Remove(probe)
			next := map[string]any{
				"baseDir":       absDir,
				"lanAccess":       lanAccess,
				"autoStart":       autoStart,
				"pin":           pin,
				"sessionSecret": s.sessionSecret,
			}
			if !s.portLocked() {
				next["port"] = port
			}
			if err := s.cfg.Save(next); err != nil {
				return err
			}
			gate.setPin(pin)
			if !s.portLocked() {
				s.portFromCfg = port
			}
			restartRequired := absDir != s.baseDir || lanAccess != s.lanAccess ||
				autoStart != s.autoStart ||
				(port != s.port && !s.portLocked())
			return sendJSON(w, 200, map[string]any{
				"baseDir":         absDir,
				"lanAccess":       lanAccess,
				"pin":             pin,
				"port":            s.port,
				"savedPort":       savedPort(s),
				"portFromEnv":     s.portFromEnv,
				"portLocked":      s.portLocked(),
				"lanUrls":         lanUrls(s.port),
				"restartRequired": restartRequired,
				"bootId":          bootID,
				"remote":          false,
			})
		}
		return &httpError{405, "method not allowed"}
	}
}

func savedPort(s *startup) int {
	if s.portLocked() {
		return s.port
	}
	if s.portFromCfg != 0 {
		return s.portFromCfg
	}
	return s.port
}

func lanUrls(port int) []string {
	urls := make([]string, 0, len(lanAddresses()))
	for _, ip := range lanAddresses() {
		if !showableIP(ip) {
			continue
		}
		urls = append(urls, "http://"+ip+":"+strconv.Itoa(port)+"/")
	}
	return urls
}

// ---------- /api/restart ----------

func makeRestartHandler(s *startup, gate *pinGate) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodPost {
			return &httpError{405, "method not allowed"}
		}
		if err := assertMutationRequest(r, s.port); err != nil {
			return err
		}
		if !isLoopbackIP(remoteAddr(r)) {
			return &httpError{403, "server cannot be restarted from a remote device"}
		}
		if _, err := readJsonBody(r); err != nil {
			return err
		}
		cmd := restartCommand()
		cmd.Env = append(os.Environ(), "TB_RESTART_WAIT=1")
		if err := cmd.Start(); err != nil {
			return err
		}
		_ = sendJSON(w, 200, map[string]any{"restarting": true, "pid": cmd.Process.Pid})
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		time.AfterFunc(time.Second, func() { os.Exit(0) })
		go func() {
			time.Sleep(50 * time.Millisecond)
			os.Exit(0)
		}()
		return nil
	}
}

// ---------- /api/state ----------

func makeStateHandler(s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			return &httpError{405, "method not allowed"}
		}
		statesMu.RLock()
		projects := make([]any, 0, len(stateOrder))
		for _, folder := range stateOrder {
			st := states[folder]
			if st == nil {
				continue
			}
			st.mu.Lock()
			watcher := st.watcher != nil
			clients := len(st.clients)
			st.mu.Unlock()
			projects = append(projects, map[string]any{
				"folder":  folder,
				"watcher": watcher,
				"clients": clients,
			})
		}
		statesMu.RUnlock()
		recentErrorsM.Lock()
		errs := make([]errorEntry, len(recentErrors))
		copy(errs, recentErrors)
		recentErrorsM.Unlock()
		sseClientsMu.Lock()
		clients := sseClients
		sseClientsMu.Unlock()
		return sendJSON(w, 200, map[string]any{
			"app":      "task-board",
			"version":  s.version,
			"sse":      clients,
			"errors":   errs,
			"projects": projects,
		})
	}
}

// ---------- static ----------

func makeStaticHandler(s *startup) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := assertLocalHost(r, s.port); err != nil {
			return err
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			return &httpError{405, "method not allowed"}
		}
		serveStatic(w, r.URL.Path)
		return nil
	}
}

// ---------- helpers ----------

func remoteAddr(r *http.Request) string {
	host := r.RemoteAddr
	if strings.HasPrefix(host, "[") {
		end := strings.Index(host, "]")
		if end != -1 {
			return host[1:end]
		}
	}
	if cut := strings.LastIndex(host, ":"); cut != -1 {
		beforeColon := host[:cut]
		if strings.Count(beforeColon, ":") > 1 {
			return host
		}
		return beforeColon
	}
	return host
}

// naturalLess compares two names: case-insensitively, with digit runs
// compared numerically.
func naturalLess(a, b string) bool {
	a = strings.ToLower(a)
	b = strings.ToLower(b)
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		ca, cb := a[i], b[j]
		if ca >= '0' && ca <= '9' && cb >= '0' && cb <= '9' {
			na, ia := 0, i
			for ia < len(a) && a[ia] >= '0' && a[ia] <= '9' {
				na = na*10 + int(a[ia]-'0')
				ia++
			}
			nb, ja := 0, j
			for ja < len(b) && b[ja] >= '0' && b[ja] <= '9' {
				nb = nb*10 + int(b[ja]-'0')
				ja++
			}
			if na != nb {
				return na < nb
			}
			i, j = ia, ja
			continue
		}
		if ca != cb {
			return ca < cb
		}
		i, j = i+1, j+1
	}
	return len(a) < len(b)
}
