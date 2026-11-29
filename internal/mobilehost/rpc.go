//go:build !js && !android && !ios

package mobilehost

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type rpcDiagnostic struct { mu sync.Mutex; data []byte }
func (d *rpcDiagnostic) Write(p []byte) (int, error) {
	d.mu.Lock(); defer d.mu.Unlock()
	n := len(p)
	if room := (16 << 10) - len(d.data); room > 0 { if len(p) > room { p = p[:room] }; d.data = append(d.data, p...) }
	return n, nil
}
func (d *rpcDiagnostic) text() string { d.mu.Lock(); defer d.mu.Unlock(); return strings.TrimSpace(string(d.data)) }

type rpcReply struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   string          `json:"error"`
}

type rpcProcess struct {
	cmd       *exec.Cmd
	input     io.WriteCloser
	writeMu   sync.Mutex
	mu        sync.Mutex
	pending   map[string]chan rpcReply
	done      chan struct{}
	failure   error
	sequence  atomic.Uint64
	closeOnce sync.Once
}

func startRPC(ctx context.Context, executable string, args []string, cwd, agentDir string, onEvent func([]byte)) (*rpcProcess, error) {
	cmd := exec.CommandContext(ctx, executable, args...)
	configureProcess(cmd)
	cmd.Dir = cwd
	cmd.Env = append(os.Environ(), "PI_CODING_AGENT_DIR="+agentDir)
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		_ = input.Close()
		return nil, err
	}
	// Keep a bounded startup diagnostic for the authorized client, never logs.
	diagnostic := &rpcDiagnostic{}
	cmd.Stderr = diagnostic
	cmd.Cancel = func() error { return input.Close() }
	cmd.WaitDelay = 4 * time.Second
	if err := cmd.Start(); err != nil {
		_ = input.Close()
		_ = output.Close()
		return nil, err
	}
	p := &rpcProcess{cmd: cmd, input: input, pending: make(map[string]chan rpcReply), done: make(chan struct{})}
	go func() {
		scanner := bufio.NewScanner(output)
		scanner.Buffer(make([]byte, 64<<10), 8<<20)
		for scanner.Scan() {
			line := scanner.Bytes()
			var reply rpcReply
			if json.Unmarshal(line, &reply) != nil {
				continue
			}
			if reply.Type == "response" {
				p.mu.Lock()
				ch := p.pending[reply.ID]
				p.mu.Unlock()
				if ch != nil {
					select {
					case ch <- reply:
					default:
					}
				}
			} else {
				onEvent(line)
			}
		}
		readErr := scanner.Err()
		if readErr != nil {
			_ = killProcessGroup(cmd)
		}
		waitErr := cmd.Wait()
		p.mu.Lock()
		p.failure = errors.Join(readErr, waitErr)
		if p.failure == nil {
			p.failure = errors.New("pi process exited")
		}
		if detail := diagnostic.text(); detail != "" {
			p.failure = fmt.Errorf("%w: %s", p.failure, detail)
		}
		p.mu.Unlock()
		onEvent([]byte(`{"type":"runtime_process_exit"}`))
		close(p.done)
	}()
	return p, nil
}

func (p *rpcProcess) call(ctx context.Context, kind string, fields map[string]any) (json.RawMessage, error) {
	id := strconv.FormatUint(p.sequence.Add(1), 10)
	message := map[string]any{"id": id, "type": kind}
	for key, value := range fields {
		if key != "id" && key != "type" {
			message[key] = value
		}
	}
	data, err := json.Marshal(message)
	if err != nil {
		return nil, err
	}
	ch := make(chan rpcReply, 1)
	p.mu.Lock()
	p.pending[id] = ch
	p.mu.Unlock()
	defer func() { p.mu.Lock(); delete(p.pending, id); p.mu.Unlock() }()
	if err := p.send(data); err != nil {
		return nil, err
	}
	select {
	case reply := <-ch:
		if !reply.Success {
			return nil, errors.New(reply.Error)
		}
		return reply.Data, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-p.done:
		p.mu.Lock()
		defer p.mu.Unlock()
		return nil, p.failure
	}
}

func (p *rpcProcess) send(data []byte) error {
	if len(data) > 4<<20 {
		return errors.New("RPC request is too large")
	}
	select {
	case <-p.done:
		return errors.New("pi is not running")
	default:
	}
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	_, err := p.input.Write(append(data, '\n'))
	return err
}

func (p *rpcProcess) answer(id string, body map[string]any) error {
	message := map[string]any{"type": "extension_ui_response", "id": id}
	for _, key := range []string{"value", "confirmed", "cancelled"} {
		if v, ok := body[key]; ok {
			message[key] = v
		}
	}
	if _, ok := message["value"]; !ok {
		if v, ok := body["text"]; ok {
			message["value"] = v
		}
	}
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	return p.send(data)
}

func (p *rpcProcess) close() {
	p.closeOnce.Do(func() {
		_ = p.input.Close()
		timer := time.NewTimer(4 * time.Second)
		defer timer.Stop()
		select {
		case <-p.done:
		case <-timer.C:
			_ = killProcessGroup(p.cmd)
			<-p.done
		}
	})
}

func rpcObject(raw json.RawMessage) (map[string]json.RawMessage, error) {
	var value map[string]json.RawMessage
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, fmt.Errorf("pi response: %w", err)
	}
	if value == nil {
		return nil, errors.New("pi returned an empty response")
	}
	return value, nil
}

func rawString(raw json.RawMessage) string { var s string; _ = json.Unmarshal(raw, &s); return s }

func textContent(raw json.RawMessage) string {
	if s := rawString(raw); s != "" {
		return s
	}
	var blocks []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &blocks) != nil {
		return ""
	}
	var out []string
	for _, block := range blocks {
		if block.Type == "text" {
			out = append(out, block.Text)
		}
	}
	return strings.Join(out, "\n")
}
