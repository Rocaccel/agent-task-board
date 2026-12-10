package server

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Rocaccel/agent-task-board-go/internal/autostart"
	"github.com/Rocaccel/agent-task-board-go/internal/config"
)

type Options struct {
	Port       int
	BaseDir    string
	Lan        bool
	Version    string
	Consoleless bool
}

var openBrowserFn = openBrowser

type App struct {
	startup *startup
	server  *http.Server
	ln      net.Listener

	mu       sync.Mutex
	serveErr error
	done     chan struct{}
}

func New(opts Options) (*App, error) {
	s, err := loadStartup(
		os.Getenv("PORT"), os.Getenv("TODO_BASE_DIR"),
		opts.Port, opts.BaseDir, opts.Lan, opts.Consoleless, opts.Version,
	)
	if err != nil {
		return nil, err
	}
	mgr := autostart.NewManager("TaskBoard", "Task Board")
	if s.autoStart {
		exe, _ := os.Executable()
		_ = mgr.Enable(exe, "--consoleless")
	} else {
		_ = mgr.Disable()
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
	mux.HandleFunc("/api/desktop-shortcut", func(w http.ResponseWriter, r *http.Request) {
		makeDesktopShortcutHandler(s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/events", func(w http.ResponseWriter, r *http.Request) {
		makeSSEHandler(gate, s).ServeHTTP(w, r)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		makeStaticHandler(s).ServeHTTP(w, r)
	})

	return &App{
		startup: s,
		server: &http.Server{
			Handler:           pinMiddleware(gate, s, mux),
			ReadHeaderTimeout: 10 * time.Second,
		},
		done: make(chan struct{}),
	}, nil
}

func (a *App) Start() (string, error) {
	addr := fmt.Sprintf("%s:%d", listenHost(a.startup.lanAccess), a.startup.port)
	ln, err := listen(addr)
	if err != nil {
		return "", err
	}
	a.ln = ln
	a.server.Addr = addr
	go func() {
		err := a.server.Serve(ln)
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		a.mu.Lock()
		a.serveErr = err
		a.mu.Unlock()
		close(a.done)
	}()
	if !a.startup.consoleless {
		if err := openBrowserFn(a.URL()); err != nil {
			fmt.Fprintf(os.Stderr, "failed to open browser: %v\n", err)
		}
	}
	return ln.Addr().String(), nil
}

func (a *App) Wait() error {
	<-a.done
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.serveErr
}

func (a *App) Shutdown(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	a.mu.Lock()
	started := a.ln != nil
	a.mu.Unlock()
	if !started {
		return nil
	}
	err := a.server.Shutdown(ctx)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func (a *App) URL() string {
	if a.ln == nil {
		return ""
	}
	return fmt.Sprintf("http://localhost:%d/", a.startup.port)
}

func (a *App) addressLines() []string {
	lines := []string{"Task Board: " + a.URL()}
	if !a.startup.lanAccess {
		return lines
	}
	if urls := lanUrls(a.startup.port); len(urls) > 0 {
		lines = append(lines, "LAN: "+strings.Join(urls, " "))
	}
	return lines
}

func resolvePort(envPort string, cfg *config.Store, cliPort int) int {
	port := config.ParsePort(envPort)
	if port == 0 {
		port = config.ParsePort(cfg.Raw()["port"])
	}
	if port == 0 {
		port = 3000
	}
	if cliPort > 0 {
		port = cliPort
	}
	return port
}

func Serve(cliPort int, cliBaseDir string, cliLan bool, cliConsoleless bool, version string) error {
	app, err := New(Options{Port: cliPort, BaseDir: cliBaseDir, Lan: cliLan, Consoleless: cliConsoleless, Version: version})
	if err != nil {
		return err
	}
	if _, err := app.Start(); err != nil {
		return err
	}
	for _, line := range app.addressLines() {
		fmt.Println(line)
	}
	return app.Wait()
}

func listen(addr string) (net.Listener, error) {
	for attempt := 0; ; attempt++ {
		ln, err := net.Listen("tcp", addr)
		if err == nil {
			return ln, nil
		}
		if isAddrInUse(err) && restartWaitMs() > 0 && attempt*100 < restartWaitMs() {
			time.Sleep(100 * time.Millisecond)
			continue
		}
		return nil, fmt.Errorf("listen: %w", err)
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
