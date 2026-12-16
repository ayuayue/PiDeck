package model

import (
	"errors"
	"strings"
	"time"
)

// Phase is how this device stands with its desktop.
type Phase int

const (
	// PhaseUnpaired has no credentials: the app shows the connect screen.
	PhaseUnpaired Phase = iota
	// PhaseConnecting is the first contact after launch or pairing.
	PhaseConnecting
	// PhaseOnline means the last request reached the desktop.
	PhaseOnline
	// PhaseReconnecting waits out an expired backoff after a failure.
	PhaseReconnecting
	// PhaseUnauthorized means the desktop revoked this device; retrying will
	// not help until the user pairs again.
	PhaseUnauthorized
)

func (p Phase) String() string {
	switch p {
	case PhaseConnecting:
		return "连接中"
	case PhaseOnline:
		return "已连接"
	case PhaseReconnecting:
		return "重连中"
	case PhaseUnauthorized:
		return "配对已失效"
	default:
		return "未连接"
	}
}

// Failure is a classified request error.
type Failure struct {
	Message string
	// Auth is set for 401/403 answers: the device session was revoked,
	// expired, or the token no longer matches.
	Auth bool
	// Offline is set when the network layer refuses to send at all.
	Offline bool
}

func (f Failure) Error() string { return f.Message }

// ErrRevoked is the failure Health records for an unauthorized answer.
var ErrRevoked = errors.New("桌面已撤销这台设备的配对")

// Backoff is the reconnect ladder in seconds, capped at 30s.
var Backoff = []time.Duration{
	time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second,
	15 * time.Second, 30 * time.Second,
}

// Health tracks connection state and the next retry without any timers of its
// own; the UI schedules RetryAt and calls Succeeded or Failed.
type Health struct {
	Phase    Phase
	Failures int
	LastErr  string
	RetryAt  time.Time
}

// Succeeded marks a request that reached the desktop.
func (h *Health) Succeeded() {
	h.Phase, h.Failures, h.LastErr, h.RetryAt = PhaseOnline, 0, "", time.Time{}
}

// Failed records a failure and schedules the next attempt. An unauthorized
// answer stops retrying and moves to PhaseUnauthorized.
func (h *Health) Failed(f Failure, now time.Time) time.Duration {
	h.LastErr = f.Message
	if f.Auth {
		h.Phase, h.Failures, h.RetryAt = PhaseUnauthorized, 0, time.Time{}
		return 0
	}
	h.Failures++
	delay := Backoff[min(h.Failures-1, len(Backoff)-1)]
	h.Phase, h.RetryAt = PhaseReconnecting, now.Add(delay)
	return delay
}

// Start marks a fresh connection attempt, keeping the failure count so the
// ladder continues across a flapping network.
func (h *Health) Start() {
	if h.Phase == PhaseOnline || h.Phase == PhaseUnpaired {
		h.Phase = PhaseConnecting
	}
}

// Due says whether the scheduled retry time has come.
func (h *Health) Due(now time.Time) bool {
	return h.Phase == PhaseReconnecting && !now.Before(h.RetryAt)
}

// Waiting is how long until the next automatic attempt, zero when one may
// start now.
func (h *Health) Waiting(now time.Time) time.Duration {
	if h.Phase != PhaseReconnecting {
		return 0
	}
	if d := h.RetryAt.Sub(now); d > 0 {
		return d
	}
	return 0
}

// Classify turns an arbitrary error into a Failure. It reads the wording of
// the desktop's web service and of Go's network stack; unknown errors stay
// retryable rather than locking the user out.
func Classify(err error, offline bool) Failure {
	if err == nil {
		return Failure{}
	}
	msg := strings.TrimSpace(err.Error())
	lower := strings.ToLower(msg)
	f := Failure{Message: msg, Offline: offline}
	if strings.Contains(msg, "401") || strings.Contains(msg, "403") ||
		strings.Contains(lower, "unauthorized") || strings.Contains(lower, "forbidden") ||
		strings.Contains(msg, "令牌") || strings.Contains(msg, "device revoked") ||
		strings.Contains(msg, "pairing revoked") {
		f.Auth = true
	}
	if msg == "" {
		f.Message = "请求失败"
	}
	return f
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}
