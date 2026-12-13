// Package model holds PiDeck mobile's UI-independent rules: pairing invites,
// connection health, message folding and list search. It imports no UI
// framework so its tests run with the plain Go toolchain.
package model

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"
)

// Invite is what a pairing QR code or link carries: the desktop's HTTPS entry
// point and the one-time eight digit code that grants this device a session.
type Invite struct {
	BaseURL string
	Code    string
}

var (
	ErrInviteEmpty    = errors.New("连接串为空")
	ErrInviteScheme   = errors.New("连接串不是 pideck://pair 邀请")
	ErrInviteURL      = errors.New("邀请里缺少入口地址")
	ErrInviteCode     = errors.New("配对码必须是 8 位数字")
	ErrInviteURLForm  = errors.New("入口地址格式不正确")
	ErrInviteInsecure = errors.New("入口必须是 https 地址（本机调试可用 http://127.0.0.1）")
)

// ParseInvite reads a pasted pairing string. It accepts the single-string form
//
//	pideck://pair?url=https%3A%2F%2Fhost&code=12345678
//
// and tolerates surrounding whitespace and a missing scheme on the URL.
func ParseInvite(raw string) (Invite, error) {
	raw = strings.TrimSpace(strings.Trim(raw, "\u200b\u00a0"))
	if raw == "" {
		return Invite{}, ErrInviteEmpty
	}
	if !strings.Contains(raw, "://") {
		return Invite{}, ErrInviteScheme
	}
	u, err := url.Parse(raw)
	if err != nil {
		return Invite{}, fmt.Errorf("%w: %v", ErrInviteScheme, err)
	}
	if !strings.EqualFold(u.Scheme, "pideck") {
		return Invite{}, ErrInviteScheme
	}
	if host := strings.ToLower(u.Host); host != "" && host != "pair" {
		return Invite{}, ErrInviteScheme
	}
	q := u.Query()
	entry := strings.TrimSpace(q.Get("url"))
	if entry == "" {
		return Invite{}, ErrInviteURL
	}
	code, err := NormalizeCode(q.Get("code"))
	if err != nil {
		return Invite{}, err
	}
	base, err := NormalizeBaseURL(entry)
	if err != nil {
		return Invite{}, err
	}
	return Invite{BaseURL: base, Code: code}, nil
}

// ManualInvite combines the address the user typed with the eight digit code,
// unless what they pasted is already a complete invite.
func ManualInvite(entry, code string) (Invite, error) {
	entry = strings.TrimSpace(entry)
	if strings.HasPrefix(strings.ToLower(entry), "pideck://") {
		return ParseInvite(entry)
	}
	if entry == "" {
		return Invite{}, ErrInviteURL
	}
	base, err := NormalizeBaseURL(entry)
	if err != nil {
		return Invite{}, err
	}
	norm, err := NormalizeCode(code)
	if err != nil {
		return Invite{}, err
	}
	return Invite{BaseURL: base, Code: norm}, nil
}

var codePattern = regexp.MustCompile(`^[0-9]{8}$`)

// NormalizeCode accepts "1234 5678", "123-456-78" or "12345678" and returns
// the bare eight digits.
func NormalizeCode(raw string) (string, error) {
	code := strings.NewReplacer(" ", "", "-", "", "\u00a0", "").Replace(strings.TrimSpace(raw))
	if !codePattern.MatchString(code) {
		return "", ErrInviteCode
	}
	return code, nil
}

// NormalizeBaseURL validates a desktop entry point and returns it without a
// trailing slash. HTTPS is required; plain HTTP is accepted only for loopback
// development, where the code never leaves the machine.
func NormalizeBaseURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", ErrInviteURL
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrInviteURLForm, err)
	}
	if u.User != nil || u.Fragment != "" || u.RawQuery != "" {
		return "", ErrInviteURLForm
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && !(scheme == "http" && isLoopback(u.Hostname())) {
		return "", ErrInviteInsecure
	}
	if u.Hostname() == "" {
		return "", ErrInviteURLForm
	}
	if port := u.Port(); port != "" {
		if n, err := net.LookupPort("tcp", port); err != nil || n <= 0 {
			return "", ErrInviteURLForm
		}
	}
	u.Scheme = scheme
	u.Path = strings.TrimRight(u.Path, "/")
	return u.String(), nil
}

func isLoopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
