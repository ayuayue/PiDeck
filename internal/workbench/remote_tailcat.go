//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

const tailcatClientPort = 18787

type tailcatPhase uint8

const (
	tailcatIdle tailcatPhase = iota
	tailcatStarting
	tailcatListening
	tailcatStopping
)

type tailcatView struct {
	path              string
	checked, checking bool
	checkFailed       bool
	phase             tailcatPhase
	address           string
	port              int
	failed, timedOut  bool
}

// remoteTailcat's job and view are owned by the UI. Workers only post results.
type remoteTailcat struct {
	view *core.Signal[tailcatView]
	run  *tailcatRun
}

type tailcatRun struct {
	cancel context.CancelFunc
}

func (h *remoteHost) tailcatContext() context.Context {
	if h.app.lifetime != nil {
		return h.app.lifetime
	}
	return h.app.cx.Context()
}

func (h *remoteHost) detectTailcat() {
	state := h.tailcat.view.GetUntracked()
	if state.checking || h.tailcat.run != nil {
		return
	}
	state.checking = true
	h.tailcat.view.Set(state)
	ctx := h.tailcatContext()
	go func() {
		path, failed := checkTailcat(ctx)
		h.app.cx.Post(func() {
			if ctx.Err() != nil {
				return
			}
			h.tailcat.view.Set(tailcatView{path: path, checked: true, checkFailed: failed})
		})
	}()
}

func checkTailcat(ctx context.Context) (path string, failed bool) {
	env := toolEnvironment()
	home, _ := os.UserHomeDir()
	candidates := []string{"/opt/homebrew/bin/tailcat", "/usr/local/bin/tailcat", "/usr/bin/tailcat", "/snap/bin/tailcat"}
	if runtime.GOOS == "windows" {
		if home != "" {
			// Use Scoop's executable directly so cancellation owns the server.
			scoop := filepath.Join(home, "scoop", "apps", "tailcat", "current", "tailcat.exe")
			if info, err := os.Stat(scoop); err == nil && !info.IsDir() {
				path = scoop
			}
			candidates = append(candidates, filepath.Join(home, "go", "bin", "tailcat.exe"))
		}
	} else if home != "" {
		candidates = append(candidates, filepath.Join(home, "go", "bin", "tailcat"))
	}
	if path == "" {
		candidates = append(candidates, tailcatPlatformCandidates()...)
		path, _ = toolLookPath("tailcat", env)
		if path == "" {
			for _, candidate := range candidates {
				if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
					path = candidate
					break
				}
			}
		}
	}
	if path == "" {
		return "", false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, "version")
	cmd.Env = env
	hideWindow(cmd)
	return path, cmd.Run() != nil
}

func (h *remoteHost) startTailcat() {
	state := h.tailcat.view.GetUntracked()
	remote := h.state.GetUntracked()
	if !remote.Running || h.tailcat.run != nil || state.checking || state.checkFailed || state.path == "" {
		return
	}
	ctx, cancel := context.WithCancel(h.tailcatContext())
	run := &tailcatRun{cancel: cancel}
	h.tailcat.run = run
	state.phase, state.port, state.failed, state.timedOut = tailcatStarting, remote.Port, false, false
	h.tailcat.view.Set(state)
	go func() {
		defer cancel()
		err := serveTailcat(ctx, state.path, remote.Port, func(address string) {
			h.app.cx.Post(func() {
				if h.tailcat.run == run && ctx.Err() == nil {
					state := h.tailcat.view.GetUntracked()
					state.phase, state.address = tailcatListening, address
					h.tailcat.view.Set(state)
				}
			})
		})
		stopped := ctx.Err() != nil
		h.app.cx.Post(func() {
			if h.tailcat.run != run {
				return
			}
			h.tailcat.run = nil
			state := h.tailcat.view.GetUntracked()
			state.failed = !stopped && state.phase != tailcatStopping
			state.timedOut = state.failed && errors.Is(err, errTailcatStartupTimeout)
			state.phase, state.address, state.port = tailcatIdle, "", 0
			h.tailcat.view.Set(state)
		})
	}()
}

func (h *remoteHost) stopTailcat() {
	if h.tailcat.run == nil {
		return
	}
	h.tailcat.run.cancel()
	state := h.tailcat.view.GetUntracked()
	state.phase, state.address = tailcatStopping, ""
	h.tailcat.view.Set(state)
}

var errTailcatStartupTimeout = errors.New("tailcat startup timed out")

func serveTailcat(ctx context.Context, path string, port int, ready func(string)) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	// Pin the target to PiDeck's loopback listener and use a fresh identity.
	target := fmt.Sprintf("%d:127.0.0.1:%d", port, port)
	cmd := exec.CommandContext(ctx, path, "--json", "--key=new", "serve", target)
	hideWindow(cmd)
	// Tailcat also prints the secret on stderr and can export it via this env var.
	cmd.Env = append(toolEnvironment(), "TAILCAT_ADDR_FILE=")
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	timer := time.AfterFunc(30*time.Second, func() { cancel(errTailcatStartupTimeout) })
	defer timer.Stop()
	address, err := readTailcatAddress(out)
	if err != nil {
		cancel(err)
	} else if timer.Stop() {
		ready(address)
		_, _ = io.Copy(io.Discard, out)
	}
	waitErr := cmd.Wait()
	if cause := context.Cause(ctx); cause != nil {
		return cause
	}
	return waitErr
}

func readTailcatAddress(out io.Reader) (string, error) {
	var info struct {
		Address string `json:"listenAddr"`
	}
	if err := json.NewDecoder(io.LimitReader(out, 8192)).Decode(&info); err != nil {
		return "", err
	}
	payload, ok := strings.CutPrefix(info.Address, "tc")
	if !ok || len(payload) < 16 || strings.ContainsFunc(payload, func(r rune) bool {
		return !(r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r == '-' || r == '_')
	}) {
		return "", errors.New("invalid tailcat address")
	}
	return info.Address, nil
}

func tailcatForwardCommand(address string, port int) string {
	return fmt.Sprintf("tailcat forward --bind=127.0.0.1 %s %d:%d", address, tailcatClientPort, port)
}
