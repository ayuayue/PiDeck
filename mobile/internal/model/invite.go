// Package model holds PiDeck mobile's UI-independent rules: connection health,
// message folding and list search. It imports no UI framework so its tests run
// with the plain Go toolchain. Pairing strings are parsed by internal/client,
// the one implementation shared with the embedded web client.
package model

import (
	"errors"
	"regexp"
	"strings"
)

var ErrInviteCode = errors.New("配对码必须是 8 位数字")

var codePattern = regexp.MustCompile(`^[0-9]{8}$`)

// NormalizeCode accepts "1234 5678", "123-456-78" or "12345678" and returns
// the bare eight digits. It only formats the input field; validation of the
// invite itself belongs to internal/client.
func NormalizeCode(raw string) (string, error) {
	code := strings.NewReplacer(" ", "", "-", "", "\u00a0", "").Replace(strings.TrimSpace(raw))
	if !codePattern.MatchString(code) {
		return "", ErrInviteCode
	}
	return code, nil
}
