// Package server is the HTTP layer of the Task Board: routing, guards,
// static files, projects, board API, config, PIN, restart and SSE.
//
// All request handling is synchronous per connection; domain mutations live
// in internal/todo and are fully serialized inside this process.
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
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/config"
	"github.com/Rocaccel/agent-task-board-go/internal/todo"
)

const (
	// MAX_BODY caps a single request body (1e6 bytes).
	MAX_BODY = 1000000
)

// maxSSEClients is the live-SSE ceiling. MAX_SSE_CLIENTS overrides it:
// Number(env) || 64, so a negative value refuses every stream.
var maxSSEClients = func() float64 {
	if raw := os.Getenv("MAX_SSE_CLIENTS"); raw != "" {
		if n, err := strconv.ParseFloat(strings.TrimSpace(raw), 64); err == nil && n != 0 {
			return n
		}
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

// PIN gate constants.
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
	portFromCli   bool
	portFromCfg   int
	lanAccess     bool
	version       string
	currentPin    string
	sessionSecret string
	globalPath    string
}

// portLocked reports whether the listen port is pinned by something the
// saved config cannot override: an environment variable or a command-line
// flag. Both are handed to the restarted child process, so a save can never
// move the port while one is set.
func (s *startup) portLocked() bool {
	return s.portFromEnv || s.portFromCli
}

// loadStartup resolves the startup settings: env, saved config, defaults.
func loadStartup(envPort string, envBaseDir string, cliPort int, cliBaseDir string, cliLan bool, version string) (*startup, error) {
	cfg := config.Load()

	// Port: flag, then a valid PORT env var, then the saved setting, then 3000.
	port := resolvePort(envPort, cfg, cliPort)
	portFromEnv := config.ParsePort(envPort) > 0
	portFromCli := cliPort > 0
	portFromCfg := config.ParsePort(cfg.Raw()["port"])

	// Base directory: env var > user config > default.
	baseDir := cfg.BaseDir(envBaseDir)
	if cliBaseDir != "" {
		baseDir = cliBaseDir
	}

	lanAccess := cfg.LanAccess() || cliLan
	currentPin := cfg.Pin()
	sessionSecret := cfg.SessionSecret()
	if sessionSecret == "" {
		sessionSecret = hex.EncodeToString(randBytes(32))
	}

	return &startup{
		cfg:           cfg,
		baseDir:       baseDir,
		port:          port,
		portFromEnv:   portFromEnv,
		portFromCli:   portFromCli,
		portFromCfg:   portFromCfg,
		lanAccess:     lanAccess,
		version:       version,
		currentPin:    currentPin,
		sessionSecret: sessionSecret,
		globalPath:    filepath.Join(baseDir, "global"),
	}, nil
}

// ensureGlobalProject creates the default project at startup: only a missing
// folder is created. An existing folder keeps whatever board file it has.
func (s *startup) ensureGlobalProject() {
	_ = os.MkdirAll(s.baseDir, 0o755)
	if _, err := os.Stat(s.globalPath); err == nil {
		return
	}
	_ = os.MkdirAll(s.globalPath, 0o755)
	todoPath := filepath.Join(s.globalPath, todo.FileNames[0])
	if err := os.WriteFile(todoPath, []byte(todo.CanonicalText()), 0o666); err != nil {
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
	if g.currentPin() == "0000" {
		return false
	}
	if isLoopbackIP(ip) {
		return false
	}
	return !hasSession
}

// setPin applies a new PIN at once.
func (g *pinGate) setPin(pin string) {
	g.mu.Lock()
	g.pin = pin
	g.mu.Unlock()
}

func (g *pinGate) currentPin() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.pin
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
	if !constantTimeCompare(given, g.currentPin()) {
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
	mac.Write([]byte("tb-pin:" + g.currentPin() + ":" + strconv.FormatInt(expires, 10)))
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

// lanAccessGlobal is set once at startup from the config (default true).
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
	if cut == -1 {
		return false
	}
	name := value[:cut]
	gotPort := value[cut+1:]
	return gotPort == strconv.Itoa(port) && allowedHostNames(port)[name]
}

func isAllowedOrigin(origin string, port int) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Scheme, "http") && isAllowedHost(u.Host, port)
}

// ---------- errors ----------

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

// errNullBody mirrors reading a field of a null JSON body: the outer handler
// answers 500.
var errNullBody = errors.New("cannot read properties of null")

// osErrCode maps a filesystem error to the Node-style errno.
func osErrCode(err error) string {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "ENOENT"
	case errors.Is(err, fs.ErrPermission):
		return "EACCES"
	case errors.Is(err, fs.ErrExist):
		return "EEXIST"
	}
	var errno syscall.Errno
	if errors.As(err, &errno) {
		switch errno {
		case syscall.ENOTDIR:
			return "ENOTDIR"
		case syscall.ENOSPC:
			return "ENOSPC"
		case syscall.EROFS:
			return "EROFS"
		}
	}
	return "EIO"
}

// ---------- live state ----------

// sseClient is one live SSE stream. Its mutex serializes writes: the ping
// loop and a broadcast can touch the same ResponseWriter from two goroutines,
// and a ResponseWriter is not safe for concurrent use.
type sseClient struct {
	w    http.ResponseWriter
	mu   sync.Mutex
	dead bool
}

// write sends one SSE chunk and flushes it. A failed write marks the client
// dead so later broadcasts skip it.
func (c *sseClient) write(text string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.dead {
		return false
	}
	_ = http.NewResponseController(c.w).SetWriteDeadline(time.Now().Add(2 * time.Second))
	if _, err := io.WriteString(c.w, text); err != nil {
		c.dead = true
		return false
	}
	if f, ok := c.w.(http.Flusher); ok {
		f.Flush()
	}
	return true
}

type folderState struct {
	// mu guards every field below. statesMu guards the states map and the
	// insertion order only; take statesMu first when both are needed.
	mu           sync.Mutex
	clients      map[*sseClient]bool
	watcher      *watcherHandle
	lastContent  string
	timer        *time.Timer
	retries      int
	watchRetries int
	firstEvent   int64
	notifySeq    int64
}

var (
	states        = make(map[string]*folderState)
	stateOrder    []string
	statesMu      sync.RWMutex
	sseClients    int
	sseClientsMu  sync.Mutex
	recentErrors  []errorEntry
	recentErrorsM sync.Mutex

	// logFile is the optional file the windowed binary writes errors to.
	// It has no console, so stderr would disappear.
	logFile   string
	logFileMu sync.Mutex
)

type errorEntry struct {
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
}

const maxErrors = 20

func logError(kind, detail string) {
	detail = strings.ReplaceAll(detail, "\r\n", " ")
	detail = strings.ReplaceAll(detail, "\n", " ")
	detail = strings.ReplaceAll(detail, "\r", " ")
	line := kind + ": " + detail
	fmt.Fprintln(os.Stderr, line)
	recentErrorsM.Lock()
	recentErrors = append(recentErrors, errorEntry{Kind: kind, Detail: detail})
	if len(recentErrors) > maxErrors {
		recentErrors = recentErrors[1:]
	}
	recentErrorsM.Unlock()
	writeLogFile(line)
}

// writeLogFile appends a timestamped line to the optional log file and
// rotates it to <path>.1 when it passes 1 MiB. No-op when unset.
func writeLogFile(line string) {
	logFileMu.Lock()
	defer logFileMu.Unlock()
	if logFile == "" {
		return
	}
	info, err := os.Stat(logFile)
	if err == nil && info.Size() > 1<<20 {
		_ = os.Rename(logFile, logFile+".1")
	}
	f, err := os.OpenFile(logFile, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o666)
	if err != nil {
		return
	}
	defer f.Close()
	fmt.Fprintln(f, time.Now().Format(time.RFC3339)+" "+line)
}

// SetLogFile makes logError append errors to path. The windowed binary has
// no console, so this keeps diagnostics after the window closes.
func SetLogFile(path string) {
	logFileMu.Lock()
	defer logFileMu.Unlock()
	logFile = path
}

// restartExtra is appended to the argument list when the server restarts
// itself. The window stores "--connect <url>" here so a restarted window
// returns to the same address instead of showing the connect screen.
var (
	restartExtraMu sync.Mutex
	restartExtra   []string
)

// SetRestartArgs stores extra arguments appended on self-restart.
func SetRestartArgs(extra ...string) {
	restartExtraMu.Lock()
	defer restartExtraMu.Unlock()
	restartExtra = append([]string{}, extra...)
}

func restartExtraSnapshot() []string {
	restartExtraMu.Lock()
	defer restartExtraMu.Unlock()
	out := make([]string, len(restartExtra))
	copy(out, restartExtra)
	return out
}

// restartArgs returns base with every "--connect <value>" pair removed,
// then extra appended. A restarted window must not carry a stale connect
// flag that would override the address it just chose.
func restartArgs(base []string, extra []string) []string {
	out := make([]string, 0, len(base)+len(extra))
	for i := 0; i < len(base); i++ {
		if base[i] == "--connect" {
			i++ // skip the URL value
			continue
		}
		out = append(out, base[i])
	}
	out = append(out, extra...)
	return out
}

func logHttp(req *http.Request, err *httpError) {
	logError("http", fmt.Sprintf("%d %s %s %s", err.status, req.Method, req.URL.String(), err.message))
}

// ---------- static ----------

var staticRoutes = map[string]staticEntry{
	"/":                     {file: "index.html", typ: "text/html; charset=utf-8"},
	"/index.html":           {file: "index.html", typ: "text/html; charset=utf-8"},
	"/todo.css":             {file: "todo.css", typ: "text/css; charset=utf-8"},
	"/app.js":               {file: "app.js", typ: "application/javascript; charset=utf-8"},
	"/favicon.svg":          {file: "favicon.svg", typ: "image/svg+xml"},
	"/manifest.webmanifest": {file: "manifest.webmanifest", typ: "application/manifest+json"},
	"/icon-192.png":         {file: "icon-192.png", typ: "image/png"},
	"/icon-512.png":         {file: "icon-512.png", typ: "image/png"},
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

// isLoopbackIP reports whether addr is a loopback address.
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
	return strings.EqualFold(filepath.Clean(p), filepath.Clean(globalPath))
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
