// Package server provides the HTTP router for the Task Board.

package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/todo"
)

// Serve starts the HTTP server and blocks. cliPort/cliBaseDir override
// config and env when > 0 / non-empty.
func Serve(cliPort int, cliBaseDir string) error {
	s, err := loadStartup(
		os.Getenv("PORT"), os.Getenv("TODO_BASE_DIR"), cliPort, cliBaseDir,
	)
	if err != nil {
		return err
	}
	lanAccessGlobal = s.lanAccess
	s.ensureGlobalProject()

	gate := newPinGate(s.sessionSecret, s.currentPin)

	mux := http.NewServeMux()
	mux.HandleFunc("/api/pin", func(w http.ResponseWriter, r *http.Request) {
		makePinHandler(gate, s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		makeProjectsHandler(s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/board", func(w http.ResponseWriter, r *http.Request) {
		makeBoardHandler(gate, s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/config", func(w http.ResponseWriter, r *http.Request) {
		makeConfigHandler(gate, s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/restart", func(w http.ResponseWriter, r *http.Request) {
		makeRestartHandler(s, gate).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/state", func(w http.ResponseWriter, r *http.Request) {
		makeStateHandler(s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/api/pick-folder", func(w http.ResponseWriter, r *http.Request) {
		makePickFolderHandler().ServeHTTP(w, r)
	})
	mux.HandleFunc("/events", func(w http.ResponseWriter, r *http.Request) {
		makeSSEHandler(gate, s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		makeStaticHandler(s).ServeHTTP(w, r)
	})

	addr := fmt.Sprintf("%s:%d", listenHost(s.lanAccess), s.port)
	fmt.Println("Task Board: http://" + addr + "/")
	server := &http.Server{
		Addr:              addr,
		Handler:           pinMiddleware(gate, s, mux),
		ReadHeaderTimeout: 10 * time.Second,
	}
	// EADDRINUSE retry: a restarted child may reach the port before the old
	// process exits.
	for attempt := 0; ; attempt++ {
		err = server.ListenAndServe()
		if err == nil {
			return nil
		}
		if isAddrInUse(err) && restartWaitMs() > 0 && attempt*100 < restartWaitMs() {
			time.Sleep(100 * time.Millisecond)
			continue
		}
		return fmt.Errorf("listen: %w", err)
	}
}

func listenHost(lan bool) string {
	if lan {
		return "0.0.0.0"
	}
	return "127.0.0.1"
}

func restartWaitMs() int {
	if v := os.Getenv("TB_RESTART_WAIT"); v != "" {
		return 15000
	}
	return 0
}

func isAddrInUse(err error) bool {
	if err == nil {
		return false
	}
	var opErr *os.SyscallError
	if errors.As(err, &opErr) {
		return opErr.Err == syscall.EADDRINUSE
	}
	return strings.Contains(err.Error(), "address already in use")
}

// ---------- request pipeline ----------

type handlerFunc func(w http.ResponseWriter, r *http.Request) error

func (h handlerFunc) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if err := h(w, r); err != nil {
		respondWithError(w, r, err)
	}
}

func respondWithError(w http.ResponseWriter, r *http.Request, err error) {
	// Handle server's httpError
	if he, ok := err.(*httpError); ok {
		logHttp(r, he)
		sendJSON(w, he.status, map[string]string{"error": he.message})
		return
	}
	// Handle todo's HTTPError (different type but same structure)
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

// assertOrigin applies the Origin guard. A missing Origin passes (curl,
// tests, direct fetch from the same page all send one in browsers). An empty
// Origin header is present, and the original rejects it.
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

// readBody reads a request body with a 1e6-byte cap and a 10 s stall timer.
// Each chunk is copied: the read buffer is reused by the next Read.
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
// nil map, like the original returning null: callers that read a field must
// turn that into an internal error.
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
	// Arrays, strings and numbers have no fields: the original reads
	// undefined from them, which is the same as an empty object here.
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
		cookie, err := gate.verify(ip, given)
		if err != nil {
			return err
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
		// Check for 409 by status code rather than type (todo uses *HTTPError, server uses *httpError)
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
			savedPort := s.port
			if s.portFromEnv {
				savedPort = s.port
			} else {
				savedPort = s.portFromCfg
				if savedPort == 0 {
					savedPort = s.port
				}
			}
			return sendJSON(w, 200, map[string]any{
				"baseDir":     s.baseDir,
				"lanAccess":   s.lanAccess,
				"pin":         gate.currentPin(),
				"port":        s.port,
				"savedPort":   savedPort,
				"portFromEnv": s.portFromEnv,
				"lanUrls":     lanUrls(s.port),
				"bootId":      bootID,
				"remote":      !isLoopbackIP(remoteAddr(r)),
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
			lanAccess := s.lanAccess
			if v, ok := body["lanAccess"]; ok {
				if _, isBool := v.(bool); !isBool {
					return &httpError{400, "lanAccess must be true or false"}
				}
				lanAccess = v.(bool)
			}
			pin := gate.currentPin()
			if raw, ok := body["pin"]; ok {
				v, isString := raw.(string)
				if !isString || !isFourDigitPin(strings.TrimSpace(v)) {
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
			resolved := userProfileRe.ReplaceAllString(dir, s.cfg.Home())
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
				"lanAccess":     lanAccess,
				"pin":           pin,
				"port":          port,
				"sessionSecret": s.sessionSecret,
			}
			if err := s.cfg.Save(next); err != nil {
				return err
			}
			// Only the PIN and the saved port apply at once. The folder and
			// the bind address are startup constants: the original reads them
			// from BASE_DIR and LAN_ACCESS until the process restarts.
			gate.setPin(pin)
			s.portFromCfg = port
			restartRequired := absDir != s.baseDir || lanAccess != s.lanAccess ||
				(port != s.port && !s.portFromEnv)
			return sendJSON(w, 200, map[string]any{
				"baseDir":         absDir,
				"lanAccess":       lanAccess,
				"pin":             pin,
				"port":            s.port,
				"savedPort":       savedPortVal(s, port),
				"portFromEnv":     s.portFromEnv,
				"lanUrls":         lanUrls(s.port),
				"restartRequired": restartRequired,
				"bootId":          bootID,
				"remote":          false,
			})
		}
		return &httpError{405, "method not allowed"}
	}
}

func savedPortVal(s *startup, newPort int) int {
	if s.portFromEnv {
		return s.port
	}
	return newPort
}

func lanUrls(port int) []string {
	urls := make([]string, 0, len(lanAddresses()))
	for _, ip := range lanAddresses() {
		urls = append(urls, "http://"+ip+":"+strconv.Itoa(port)+"/")
	}
	return urls
}

func isFourDigitPin(pin string) bool {
	if len(pin) != 4 {
		return false
	}
	for i := 0; i < 4; i++ {
		if pin[i] < '0' || pin[i] > '9' {
			return false
		}
	}
	return true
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
		// Respond before exiting so the client gets the answer. Flush it, then
		// exit shortly after; the 1 s fallback covers a client that stalls.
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
	// Handle IPv6 addresses with brackets: [::1]:port or [::ffff:127.0.0.1]:port
	if strings.HasPrefix(host, "[") {
		end := strings.Index(host, "]")
		if end != -1 {
			return host[1:end]
		}
	}
	// Handle IPv4: 127.0.0.1:port or IPv6 without brackets: ::1:port
	if cut := strings.LastIndex(host, ":"); cut != -1 {
		// Make sure it's not an IPv6 address without brackets (multiple colons)
		beforeColon := host[:cut]
		if strings.Count(beforeColon, ":") > 1 {
			// IPv6 without brackets, return as is
			return host
		}
		return beforeColon
	}
	return host
}

// naturalLess compares two names the way localeCompare(numeric:true,
// sensitivity:'base') does: case-insensitively, with digit runs compared
// numerically.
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
