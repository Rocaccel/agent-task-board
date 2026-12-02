// Package server is the HTTP layer of the Task Board: routing, guards,
// static files, projects, board API, config, PIN, restart and SSE.
//
// It is a faithful port of server.js from agent-task-board 0.29.1. All
// request handling is synchronous per connection; domain mutations live in
// internal/todo and are fully serialized inside this process.
package server

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/config"
	"github.com/Rocaccel/agent-task-board-go/internal/todo"
)

const (
	// MAX_BODY caps a single request body (1 MiB, matching the original).
	MAX_BODY = 1 << 20
)

// maxSSEClients is the live-SSE ceiling. Every connection pins a folder
// watcher and a socket. MAX_SSE_CLIENTS overrides it, like the original.
var maxSSEClients = func() int {
	if n := config.ParsePort(os.Getenv("MAX_SSE_CLIENTS")); n > 0 {
		return n
	}
	return 64
}()

var (
	// BOOT_ID identifies this process instance; the UI waits for a new
	// value after a restart.
	bootID = time.Now().Format("20060102150405") + "-" + hex.EncodeToString(randBytes(3))
)

// randBytes returns n random bytes.
func randBytes(n int) []byte {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return b
}

// PIN gate constants, matching the original.
const (
	pinCookie     = "tb_pin"
	pinTTLMS      = 30 * 24 * 60 * 60 * 1000
	pinMaxAge     = pinTTLMS / 1000
	pinMaxHits    = 5
	pinBlockAfter = 10
	pinBlockMS    = 5 * 60 * 1000
	pinWindowMS   = 60 * 1000
)

// ---------- startup configuration ----------

type startup struct {
	cfg           *config.Store
	baseDir       string
	port          int
	portFromEnv   bool
	portFromCfg   int
	lanAccess     bool
	currentPin    string
	sessionSecret string
	globalPath    string
}

// loadStartup resolves the startup settings exactly as server.js does.
func loadStartup(envPort string, envBaseDir string, cliPort int, cliBaseDir string) (*startup, error) {
	cfg := config.Load()

	// Port: valid PORT env var wins, then the saved setting, then 3000.
	portFromEnv := config.ParsePort(envPort)
	port := portFromEnv
	if port == 0 {
		port = config.ParsePort(cfg.Raw()["port"])
	}
	if port == 0 {
		port = 3000
	}
	if cliPort > 0 {
		port = cliPort
	}
	portFromCfg := config.ParsePort(cfg.Raw()["port"])

	// Base directory: env var > user config > default.
	baseDir := cfg.BaseDir(envBaseDir)
	if cliBaseDir != "" {
		baseDir = cliBaseDir
	}

	lanAccess := cfg.LanAccess()
	currentPin := cfg.Pin()
	sessionSecret := cfg.SessionSecret()
	if sessionSecret == "" && currentPin != "0000" {
		sessionSecret = hex.EncodeToString(randBytes(32))
	}

	return &startup{
		cfg:           cfg,
		baseDir:       baseDir,
		port:          port,
		portFromEnv:   portFromEnv > 0,
		portFromCfg:   portFromCfg,
		lanAccess:     lanAccess,
		currentPin:    currentPin,
		sessionSecret: sessionSecret,
		globalPath:    filepath.Join(baseDir, "global"),
	}, nil
}

// ensureGlobalProject creates the default project at startup, matching the
// original. It is non-fatal: a failure is logged and the first request can
// still create it.
func (s *startup) ensureGlobalProject() {
	_ = os.MkdirAll(s.baseDir, 0o755)
	_ = os.MkdirAll(s.globalPath, 0o755)
	todoPath := filepath.Join(s.globalPath, todo.FileNames[0])
	if _, err := os.Stat(todoPath); err == nil {
		return
	}
	canonical := todo.CanonicalText()
	if err := os.WriteFile(todoPath, []byte(canonical), 0o666); err != nil {
		logError("startup", "global project: "+err.Error())
	}
}

// ---------- PIN gate ----------

type pinState struct {
	hits         []int64
	failures     int
	blockedUntil int64
}

type pinGate struct {
	secret string
	pin    string
	mu     sync.Mutex
	states map[string]*pinState
}

func newPinGate(secret, pin string) *pinGate {
	return &pinGate{
		secret: secret,
		pin:    pin,
		states: make(map[string]*pinState),
	}
}

func (g *pinGate) required(ip string, hasSession bool) bool {
	if g.pin == "0000" {
		return false
	}
	if isLoopbackIP(ip) {
		return false
	}
	return !hasSession
}

func (g *pinGate) blocked(ip string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	st := g.states[ip]
	if st == nil {
		return false
	}
	now := time.Now().UnixMilli()
	if st.blockedUntil > now {
		return true
	}
	cutoff := now - pinWindowMS
	hits := st.hits[:0]
	for _, t := range st.hits {
		if t >= cutoff {
			hits = append(hits, t)
		}
	}
	st.hits = hits
	return len(st.hits) >= pinMaxHits
}

func (g *pinGate) recordFailure(ip string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	st := g.states[ip]
	if st == nil {
		st = &pinState{}
		g.states[ip] = st
	}
	now := time.Now().UnixMilli()
	cutoff := now - pinWindowMS
	hits := st.hits[:0]
	for _, t := range st.hits {
		if t >= cutoff {
			hits = append(hits, t)
		}
	}
	st.hits = append(hits, now)
	st.failures++
	if st.failures >= pinBlockAfter {
		st.blockedUntil = now + pinBlockMS
		st.failures = 0
	}
}

func (g *pinGate) clear(ip string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.states, ip)
}

// verify checks a submitted PIN. On success it returns the Set-Cookie value;
// on failure it returns an *httpError.
func (g *pinGate) verify(ip string, given string) (string, *httpError) {
	if g.blocked(ip) {
		return "", &httpError{429, "too many attempts, try again later"}
	}
	if !constantTimeCompare(given, g.pin) {
		g.recordFailure(ip)
		return "", &httpError{401, "wrong PIN"}
	}
	g.clear(ip)
	expires := time.Now().UnixMilli() + pinTTLMS
	cookie := pinCookie + "=" + strconv.FormatInt(expires, 10) + "." + g.signPin(expires) +
		"; Path=/; Max-Age=" + strconv.Itoa(pinMaxAge) + "; HttpOnly; SameSite=Lax"
	return cookie, nil
}

func (g *pinGate) signPin(expires int64) string {
	mac := hmac.New(sha256.New, []byte(g.secret))
	mac.Write([]byte("tb-pin:" + g.pin + ":" + strconv.FormatInt(expires, 10)))
	return hex.EncodeToString(mac.Sum(nil))
}

func constantTimeCompare(a, b string) bool {
	return hmac.Equal([]byte(a), []byte(b))
}

func (g *pinGate) hasSession(cookieHeader string) bool {
	raw := readCookie(cookieHeader, pinCookie)
	cut := strings.LastIndex(raw, ".")
	if cut <= 0 {
		return false
	}
	expiresStr := raw[:cut]
	expires, err := strconv.ParseInt(expiresStr, 10, 64)
	if err != nil || expires <= time.Now().UnixMilli() {
		return false
	}
	return constantTimeCompare(raw[cut+1:], g.signPin(expires))
}

// ---------- Host / Origin guards ----------

var loopbackNames = map[string]bool{"localhost": true, "127.0.0.1": true, "[::1]": true}

var lanNamesCache struct {
	mu    sync.Mutex
	at    int64
	names map[string]bool
}

func lanAddresses() []string {
	var out []string
	ifaces, err := net.Interfaces()
	if err != nil {
		return out
	}
	for _, iface := range ifaces {
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() || ip.To4() == nil {
				continue
			}
			out = append(out, ip.String())
		}
	}
	return out
}

// lanAccessGlobal is set once at startup from the config.
var lanAccessGlobal = false

func allowedHostNames(port int) map[string]bool {
	if !lanAccessGlobal {
		return loopbackNames
	}
	now := time.Now().UnixMilli()
	lanNamesCache.mu.Lock()
	defer lanNamesCache.mu.Unlock()
	if lanNamesCache.names != nil && now-lanNamesCache.at < 30000 {
		return lanNamesCache.names
	}
	names := make(map[string]bool)
	for k := range loopbackNames {
		names[k] = true
	}
	for _, ip := range lanAddresses() {
		names[ip] = true
	}
	if host, err := os.Hostname(); err == nil {
		names[strings.ToLower(host)] = true
	}
	lanNamesCache.names = names
	lanNamesCache.at = now
	return names
}

func isAllowedHost(host string, port int) bool {
	value := strings.ToLower(host)
	cut := strings.LastIndex(value, ":")
	var name string
	if cut == -1 {
		name = value
	} else {
		name = value[:cut]
	}
	return allowedHostNames(port)[name]
}

func isAllowedOrigin(origin string, port int) bool {
	if !strings.HasPrefix(origin, "http://") {
		return false
	}
	rest := origin[len("http://"):]
	cut := strings.IndexAny(rest, "/?#")
	var host string
	if cut == -1 {
		host = rest
	} else {
		host = rest[:cut]
	}
	return isAllowedHost(host, port)
}

// ---------- errors ----------

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

// ---------- live state ----------

type folderState struct {
	clients      map[http.ResponseWriter]bool
	watcher      *watcherHandle
	lastContent  string
	timer        *time.Timer
	retries      int
	watchRetries int
	firstEvent   int64
}

var (
	states        = make(map[string]*folderState)
	statesMu      sync.RWMutex
	sseClients    int
	sseClientsMu  sync.Mutex
	recentErrors  []errorEntry
	recentErrorsM sync.Mutex
)

type errorEntry struct {
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
	At     int64  `json:"at"`
}

const maxErrors = 20

func logError(kind, detail string) {
	detail = strings.ReplaceAll(detail, "\r\n", " ")
	detail = strings.ReplaceAll(detail, "\n", " ")
	detail = strings.ReplaceAll(detail, "\r", " ")
	line := kind + ": " + detail
	fmt.Fprintln(os.Stderr, line)
	recentErrorsM.Lock()
	recentErrors = append(recentErrors, errorEntry{Kind: kind, Detail: detail, At: time.Now().UnixMilli()})
	if len(recentErrors) > maxErrors {
		recentErrors = recentErrors[1:]
	}
	recentErrorsM.Unlock()
}

func logHttp(req *http.Request, err *httpError) {
	logError("http", fmt.Sprintf("%d %s %s %s", err.status, req.Method, req.URL.String(), err.message))
}

// ---------- static ----------

var staticRoutes = map[string]staticEntry{
	"/":            {file: "index.html", typ: "text/html; charset=utf-8"},
	"/index.html":  {file: "index.html", typ: "text/html; charset=utf-8"},
	"/todo.css":    {file: "todo.css", typ: "text/css; charset=utf-8"},
	"/app.js":      {file: "app.js", typ: "application/javascript; charset=utf-8"},
	"/favicon.svg": {file: "favicon.svg", typ: "image/svg+xml"},
}

type staticEntry struct {
	file string
	typ  string
}

// serveStatic writes an embedded asset. The data is populated by the embed
// directives in embed.go.
func serveStatic(w http.ResponseWriter, pathname string) {
	entry, ok := staticRoutes[pathname]
	if !ok {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, "not found")
		return
	}
	data, err := asset(entry.file)
	if err != nil {
		logError("static", entry.file+": "+err.Error())
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusInternalServerError)
		io.WriteString(w, "internal error")
		return
	}
	w.Header().Set("Content-Type", entry.typ)
	w.WriteHeader(http.StatusOK)
	w.Write(data)
}

// isLoopbackIP reports whether addr is a loopback address, matching the
// original: only the three forms Node sees on a local socket count.
func isLoopbackIP(addr string) bool {
	host := addr
	if h, _, err := net.SplitHostPort(addr); err == nil {
		host = h
	}
	return host == "127.0.0.1" || host == "::1" || host == "::ffff:127.0.0.1"
}

// readCookie extracts a single cookie value from the Cookie header.
func readCookie(header, name string) string {
	for _, part := range strings.Split(header, ";") {
		cut := strings.Index(part, "=")
		if cut == -1 {
			continue
		}
		if strings.TrimSpace(part[:cut]) == name {
			return strings.TrimSpace(part[cut+1:])
		}
	}
	return ""
}

// projectPath validates and resolves a project folder under baseDir.
func projectPath(baseDir string, name string) (string, error) {
	safe := strings.TrimSpace(name)
	if !projectNameRe.MatchString(safe) {
		return "", &httpError{400, "invalid project name"}
	}
	return filepath.Join(baseDir, safe), nil
}

var projectNameRe = regexp.MustCompile(`^[\p{L}\p{N}_-]+$`)

func isGlobalProject(baseDir, globalPath, name string) bool {
	p, err := projectPath(baseDir, name)
	if err != nil {
		return false
	}
	// Case-insensitive comparison on Windows (matches Node.js behavior)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Clean(p), filepath.Clean(globalPath))
	}
	return filepath.Clean(p) == filepath.Clean(globalPath)
}

// assertProjectDirectory checks that p is a real directory inside baseDir,
// rejecting symlinks and junctions.
func assertProjectDirectory(p, baseDir string) error {
	st, err := os.Lstat(p)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return &httpError{400, "project not found"}
		}
		return err
	}
	if !st.IsDir() || st.Mode()&os.ModeSymlink != 0 {
		return &httpError{400, "project is not a regular directory"}
	}
	baseReal, err := filepath.EvalSymlinks(baseDir)
	if err != nil {
		baseReal = baseDir
	}
	projectReal, err := filepath.EvalSymlinks(p)
	if err != nil {
		projectReal = p
	}
	if projectReal == baseReal ||
		!strings.HasPrefix(projectReal, baseReal+string(filepath.Separator)) {
		return &httpError{400, "project outside the projects directory"}
	}
	return nil
}

// requireProject resolves a project folder, optionally creating it.
func requireProject(baseDir, globalPath, name string, create bool) (string, error) {
	p, err := projectPath(baseDir, name)
	if err != nil {
		return "", err
	}
	_, err = os.Lstat(p)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			return "", err
		}
		if create {
			if err := os.MkdirAll(p, 0o755); err != nil {
				return "", err
			}
			todoPath := filepath.Join(p, todo.FileNames[0])
			if err := os.WriteFile(todoPath, []byte(todo.CanonicalText()), 0o666); err != nil {
				return "", err
			}
			return p, nil
		}
		return "", &httpError{400, "project not found: " + name}
	}
	if err := assertProjectDirectory(p, baseDir); err != nil {
		return "", err
	}
	return p, nil
}
