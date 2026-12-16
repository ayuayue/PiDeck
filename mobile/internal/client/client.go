package client

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Credentials struct {
	BaseURL  string `json:"baseURL"`
	DeviceID string `json:"deviceId"`
	Token    string `json:"token"`
	HostName string `json:"hostName"`
}

func (Credentials) String() string   { return "[PiDeck credentials]" }
func (Credentials) GoString() string { return "[PiDeck credentials]" }

var (
	ErrInvalid  = errors.New("invalid PiDeck input")
	ErrNetwork  = errors.New("PiDeck connection failed")
	ErrProtocol = errors.New("invalid PiDeck response")
	ErrRevoked  = errors.New("PiDeck authorization expired or revoked")
	ErrBusy     = errors.New("PiDeck operation already in progress")
	inviteCode  = regexp.MustCompile(`^([0-9]{8}|[A-Za-z0-9_-]{43})$`)
)

type HTTPError int

func (status HTTPError) Error() string { return fmt.Sprintf("PiDeck HTTP %d", status) }

func endpoint(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery || strings.Contains(raw, "#") || strings.Contains(parsed.Path, `\`) {
		return "", ErrInvalid
	}
	for _, segment := range strings.Split(parsed.Path, "/") {
		if segment == ".." || segment == "." {
			return "", ErrInvalid
		}
	}
	return strings.TrimRight(parsed.String(), "/"), nil
}

func ParseInvite(raw string) (baseURL, code string, err error) {
	raw = strings.TrimSpace(raw)
	if parts := strings.Fields(raw); len(parts) == 2 {
		baseURL, code = parts[0], parts[1]
	} else {
		invite, parseErr := url.Parse(raw)
		if parseErr != nil || invite.Scheme != "pideck" || invite.Host != "pair" || invite.User != nil || invite.Path != "" || strings.Contains(raw, "#") {
			return "", "", ErrInvalid
		}
		query, parseErr := url.ParseQuery(invite.RawQuery)
		if parseErr != nil || len(query) != 2 || len(query["url"]) != 1 || len(query["code"]) != 1 {
			return "", "", ErrInvalid
		}
		baseURL, code = query.Get("url"), query.Get("code")
	}
	baseURL, err = endpoint(baseURL)
	if err != nil || !inviteCode.MatchString(code) {
		return "", "", ErrInvalid
	}
	return baseURL, code, nil
}

type Client struct {
	credentials Credentials
	http        *http.Client
	mu          sync.Mutex
	active      map[string]bool
	watchID     string
	sendEpoch   uint64
	settled     chan struct{}
	revoked     context.Context
	revoke      context.CancelFunc
}

func New(credentials Credentials) *Client {
	ctx, cancel := context.WithCancel(context.Background())
	return &Client{credentials: credentials, active: make(map[string]bool), revoked: ctx, revoke: cancel, http: &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func Pair(ctx context.Context, baseURL, code, deviceName string) (Credentials, error) {
	return New(Credentials{BaseURL: baseURL}).pair(ctx, code, deviceName)
}

func (client *Client) pair(ctx context.Context, code, deviceName string) (Credentials, error) {
	base, err := endpoint(client.credentials.BaseURL)
	code, deviceName = strings.TrimSpace(code), strings.TrimSpace(deviceName)
	if err != nil || !inviteCode.MatchString(code) || deviceName == "" {
		return Credentials{}, ErrInvalid
	}
	var result Credentials
	err = client.do(ctx, "/api/pair/exchange", Object{"code": code, "deviceName": deviceName}, &result)
	if err != nil {
		return Credentials{}, err
	}
	if result.DeviceID == "" || !validToken(result.Token) || result.HostName == "" {
		return Credentials{}, ErrProtocol
	}
	result.BaseURL = base
	return result, nil
}

func validToken(token string) bool {
	return token != "" && strings.IndexFunc(token, func(char rune) bool { return char < 33 || char > 126 }) < 0
}

type Object = map[string]any

func (client *Client) open(ctx context.Context, path string, body Object, stream bool) (*http.Response, error) {
	parsed, parseErr := url.ParseRequestURI(path)
	if parseErr != nil || !strings.HasPrefix(path, "/api/") || strings.Contains(parsed.Path, "//") || strings.HasSuffix(parsed.Path, "/") || strings.ContainsAny(parsed.Path, `\#`) {
		return nil, ErrInvalid
	}
	for _, part := range strings.Split(parsed.Path, "/") {
		if part == "." || part == ".." {
			return nil, ErrInvalid
		}
	}
	base, err := endpoint(client.credentials.BaseURL)
	if err != nil {
		return nil, err
	}
	if client.revoked.Err() != nil {
		return nil, ErrRevoked
	}
	method := http.MethodGet
	var payload io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, ErrInvalid
		}
		method, payload = http.MethodPost, bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, base+path, payload)
	if err != nil {
		return nil, ErrInvalid
	}
	request.Header.Set("User-Agent", "PiDeckMobile/1")
	request.Header.Set("Accept", "application/json")
	if stream {
		request.Header.Set("Accept", "text/event-stream")
	}
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	pairing := path == "/api/pair/exchange" && client.credentials.Token == ""
	if !pairing {
		if !validToken(client.credentials.Token) {
			return nil, ErrInvalid
		}
		request.Header.Set("Authorization", "Bearer "+client.credentials.Token)
	}
	response, err := client.http.Do(request)
	if err != nil {
		return nil, client.failure(ctx)
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		if !pairing && response.StatusCode == http.StatusUnauthorized {
			client.revoke()
			return nil, ErrRevoked
		}
		return nil, HTTPError(response.StatusCode)
	}
	return response, nil
}

func (client *Client) failure(ctx context.Context) error {
	if client.revoked.Err() != nil {
		return ErrRevoked
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return ErrNetwork
}

func (client *Client) do(ctx context.Context, path string, body Object, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	defer context.AfterFunc(client.revoked, cancel)()
	response, err := client.open(ctx, path, body, false)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	const limit = 32 << 20
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return client.failure(ctx)
	}
	if len(data) > limit || json.Unmarshal(data, out) != nil {
		return ErrProtocol
	}
	return nil
}
