//go:build !js && !android && !ios

// Package mobilehost serves the existing phone protocol from an optional Linux
// runtime. Pi owns session files; this package owns only processes and projections.
package mobilehost

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"example.com/pideck/internal/appinfo"
	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
)

// Config names app-owned storage, never another pi installation's session folder.
// Token is supplied by the Android service and changes on every service start.
type Config struct {
	DataDir, Workspace, Token, Pi, PhoneExtension string
}

// Host is independent of NSGo and desktop services.
type Host struct {
	cfg      Config
	ctx      context.Context
	cancel   context.CancelFunc
	root     *os.Root
	mu       sync.Mutex
	sessions map[string]*session
	closed   bool
}

// New opens app-owned storage. It does not start pi or make network requests.
func New(ctx context.Context, cfg Config) (*Host, error) {
	if len(cfg.Token) < 32 {
		return nil, errors.New("runtime token must contain at least 32 characters")
	}
	if cfg.DataDir == "" || cfg.Workspace == "" {
		return nil, errors.New("runtime storage is required")
	}
	var err error
	if cfg.DataDir, err = filepath.Abs(cfg.DataDir); err != nil {
		return nil, err
	}
	if cfg.Workspace, err = filepath.Abs(cfg.Workspace); err != nil {
		return nil, err
	}
	if cfg.Pi == "" {
		cfg.Pi = "pi"
	}
	for _, dir := range []string{cfg.Workspace, filepath.Join(cfg.DataDir, "sessions"), filepath.Join(cfg.DataDir, "agent")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
	}
	cfg.Workspace, err = filepath.EvalSymlinks(cfg.Workspace)
	if err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(cfg.Workspace)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	return &Host{cfg: cfg, ctx: ctx, cancel: cancel, root: root, sessions: make(map[string]*session)}, nil
}

// Close gives pi a bounded opportunity to persist its session before termination.
func (h *Host) Close() error {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return nil
	}
	h.closed = true
	list := make([]*session, 0, len(h.sessions))
	for _, s := range h.sessions {
		list = append(list, s)
	}
	h.mu.Unlock()
	var wg sync.WaitGroup
	for _, s := range list {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.launchMu.Lock()
			defer s.launchMu.Unlock()
			s.mu.Lock()
			p := s.proc
			s.mu.Unlock()
			if p != nil {
				p.close()
			}
		}()
	}
	wg.Wait()
	h.cancel()
	return h.root.Close()
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func problem(w http.ResponseWriter, status int, err error) {
	writeJSON(w, status, map[string]string{"error": apptext.T("本机运行失败：%s", err.Error())})
}

func decode(w http.ResponseWriter, r *http.Request, value any) error {
	defer r.Body.Close()
	reader := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20))
	if err := reader.Decode(value); err != nil {
		return err
	}
	var extra any
	if err := reader.Decode(&extra); err != io.EOF {
		return errors.New("expected one JSON record")
	}
	return nil
}

// Handler rejects browser origins: the loopback API is for the native client.
func (h *Host) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/ping", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]string{"name": "PiDeck Runtime", "version": appinfo.Version, "host": "Android", "os": "linux"})
	})
	mux.HandleFunc("GET /api/state", h.state)
	mux.HandleFunc("POST /api/sessions", h.createSession)
	mux.HandleFunc("GET /api/session/{id}", h.transcript)
	mux.HandleFunc("GET /api/session/{id}/options", h.options)
	mux.HandleFunc("GET /api/session/{id}/commands", h.commands)
	mux.HandleFunc("POST /api/sessions/{id}/{action}", h.action)
	mux.HandleFunc("GET /api/files", h.files)
	mux.HandleFunc("GET /api/file", h.file)
	mux.HandleFunc("POST /api/file", h.saveFile)
	mux.HandleFunc("GET /api/agents", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, remotewire.Agents{Agents: []remotewire.Agent{{ID: "", Name: "pi"}}})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		problem(w, http.StatusNotImplemented, errors.New("this feature is not available in the local runtime"))
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
			problem(w, http.StatusForbidden, errors.New("browser requests are not accepted"))
			return
		}
		host := r.Host
		if name, _, err := net.SplitHostPort(host); err == nil {
			host = name
		}
		if host != "localhost" {
			ip := net.ParseIP(strings.Trim(host, "[]"))
			if ip == nil || !ip.IsLoopback() {
				problem(w, 403, errors.New("invalid runtime host"))
				return
			}
		}
		actual := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(actual), []byte(h.cfg.Token)) != 1 {
			problem(w, 401, errors.New("invalid runtime token"))
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (h *Host) state(w http.ResponseWriter, r *http.Request) {
	if err := h.discover(); err != nil {
		problem(w, 500, err)
		return
	}
	h.mu.Lock()
	list := make([]*session, 0, len(h.sessions))
	for _, s := range h.sessions {
		list = append(list, s)
	}
	h.mu.Unlock()
	projects := map[string]*remotewire.Project{}
	project := func(path string) *remotewire.Project {
		if p := projects[path]; p != nil {
			return p
		}
		p := &remotewire.Project{Path: path, Name: filepath.Base(path), Sessions: []remotewire.Session{}}
		projects[path] = p
		return p
	}
	project(h.cfg.Workspace)
	for _, s := range list {
		if err := s.refresh(); err != nil && !errors.Is(err, os.ErrNotExist) {
			problem(w, 500, err)
			return
		}
		s.mu.Lock()
		cwd := s.cwd
		s.mu.Unlock()
		project(cwd).Sessions = append(project(cwd).Sessions, s.view())
	}
	out := remotewire.Snapshot{Name: "PiDeck Runtime", Version: appinfo.Version, Host: "Android", Projects: []remotewire.Project{}}
	for _, p := range projects {
		sort.Slice(p.Sessions, func(i, j int) bool {
			if p.Sessions[i].Updated == p.Sessions[j].Updated {
				return p.Sessions[i].ID < p.Sessions[j].ID
			}
			return p.Sessions[i].Updated > p.Sessions[j].Updated
		})
		out.Projects = append(out.Projects, *p)
	}
	sort.Slice(out.Projects, func(i, j int) bool { return out.Projects[i].Path < out.Projects[j].Path })
	writeJSON(w, 200, out)
}

func sessionID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	v := hex.EncodeToString(b[:])
	return v[:8] + "-" + v[8:12] + "-" + v[12:16] + "-" + v[16:20] + "-" + v[20:]
}

func validID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, c := range id {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
		} else if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

func (h *Host) find(id string) (*session, error) {
	if !validID(id) {
		return nil, errors.New("invalid session ID")
	}
	if err := h.discover(); err != nil {
		return nil, err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, errors.New("runtime is stopping")
	}
	s := h.sessions[id]
	if s == nil {
		return nil, os.ErrNotExist
	}
	return s, nil
}

func (h *Host) process(ctx context.Context, s *session) (*rpcProcess, error) {
	s.launchMu.Lock()
	defer s.launchMu.Unlock()
	if err := h.ctx.Err(); err != nil {
		return nil, err
	}
	h.mu.Lock()
	closed := h.closed
	h.mu.Unlock()
	if closed {
		return nil, errors.New("runtime is stopping")
	}
	s.mu.Lock()
	p, cwd := s.proc, s.cwd
	s.mu.Unlock()
	if p != nil {
		select {
		case <-p.done:
		default:
			return p, nil
		}
	}
	if err := initSessionFile(s.path, s.id, cwd); err != nil {
		return nil, err
	}
	args := []string{"--mode", "rpc", "--session", s.path}
	if h.cfg.PhoneExtension != "" {
		args = append(args, "--extension", h.cfg.PhoneExtension)
	}
	p, err := startRPC(h.ctx, h.cfg.Pi, args, cwd, filepath.Join(h.cfg.DataDir, "agent"), s.event)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.proc = p
	s.failure = ""
	s.mu.Unlock()
	probe, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	state, err := p.call(probe, "get_state", nil)
	if err == nil {
		var current struct {
			ID string `json:"sessionId"`
		}
		err = json.Unmarshal(state, &current)
		if err == nil && current.ID != s.id {
			err = errors.New("pi returned a different session ID")
		}
	}
	if err != nil {
		p.close()
		return nil, fmt.Errorf("pi startup: %w", err)
	}
	return p, nil
}
