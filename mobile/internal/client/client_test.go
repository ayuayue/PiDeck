package client

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func waitForTestProxy(test *testing.T, proxy *httptest.Server) {
	test.Helper()
	addr := proxy.Listener.Addr().(*net.TCPAddr)
	if addr.IP.String() != "127.0.0.1" || addr.Port == 0 {
		test.Fatal("expected IPv4 loopback proxy")
	}
	config := proxy.Client().Transport.(*http.Transport).TLSClientConfig.Clone()
	config.ServerName = addr.IP.String()
	for attempt := 1; ; attempt++ {
		conn, err := net.DialTimeout("tcp4", addr.String(), 2*time.Second)
		if err != nil {
			var call *os.SyscallError
			timedOut := errors.Is(err, syscall.ETIMEDOUT) || (runtime.GOOS == "windows" && errors.Is(err, syscall.Errno(10060)))
			if !timedOut || !errors.As(err, &call) || (call.Syscall != "connect" && call.Syscall != "connectex") {
				test.Fatalf("TLS fixture dial: %v", err)
			}
			test.Logf("TLS fixture %s probe %d: connect ETIMEDOUT", addr, attempt)
			if attempt == 3 {
				test.Fatalf("TLS fixture readiness failed: %v", err)
			}
			continue
		}
		defer conn.Close()
		if err := conn.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
			test.Fatal(err)
		}
		client := tls.Client(conn, config)
		if err := client.Handshake(); err != nil {
			test.Fatalf("TLS fixture handshake: %v", err)
		}
		if err := client.Close(); err != nil {
			test.Fatalf("TLS fixture close: %v", err)
		}
		test.Logf("TLS fixture %s ready; connect ETIMEDOUT count=%d", addr, attempt-1)
		return
	}
}

func fixture(test *testing.T, handler http.HandlerFunc) *Client {
	test.Helper()
	server := httptest.NewTLSServer(handler)
	test.Cleanup(server.Close)
	waitForTestProxy(test, server)
	client := New(Credentials{BaseURL: server.URL, Token: "sample"})
	client.http.Transport = server.Client().Transport
	return client
}

func TestInvite(test *testing.T) {
	secret := strings.Repeat("aB9-_", 8) + "Q1x"
	base, code, err := ParseInvite("pideck://pair?url=https%3A%2F%2Fphone.trycloudflare.com&code=" + secret)
	if err != nil || base != "https://phone.trycloudflare.com" || code != secret {
		test.Fatal("quick tunnel invite")
	}
	for _, raw := range []string{"pideck://pair?url=https%3A%2F%2Fhost%2Fprefix%2F&code=01234567", "https://host/prefix 01234567"} {
		base, code, err := ParseInvite(raw)
		if err != nil || base != "https://host/prefix" || code != "01234567" {
			test.Fatal("invite")
		}
	}
	for _, raw := range []string{"http://localhost 01234567", "https://user@host 01234567", "https://host/path?token=x 01234567", "https://host １２３４５６７８", "pideck://pair?code=12345678&code=87654321&url=https://host", "https://host/../prefix 01234567"} {
		if _, _, err := ParseInvite(raw); err != ErrInvalid {
			test.Fatal("invalid invite accepted")
		}
	}
}

func TestExchange(test *testing.T) {
	client := fixture(test, func(writer http.ResponseWriter, request *http.Request) {
		var body map[string]string
		if request.Method != "POST" || request.URL.RequestURI() != "/api/pair/exchange" || request.UserAgent() != "PiDeckMobile/1" || request.Header.Get("Authorization") != "" || json.NewDecoder(request.Body).Decode(&body) != nil || len(body) != 2 || body["code"] != "01234567" || body["deviceName"] != "phone" {
			test.Error("exchange request")
		}
		fmt.Fprint(writer, `{"deviceId":"device","hostName":"desktop","token":"sensitive","baseURL":"https://other"}`)
	})
	client.credentials.Token = ""
	credentials, err := client.pair(test.Context(), "01234567", "phone")
	if err != nil || credentials.BaseURL != client.credentials.BaseURL || credentials.DeviceID != "device" || credentials.HostName != "desktop" || credentials.Token != "sensitive" || strings.Contains(fmt.Sprintf("%+v %#v", credentials, credentials), "sensitive") {
		test.Fatal("exchange result")
	}
}

func TestRedirectAndRevocation(test *testing.T) {
	var count atomic.Int32
	client := fixture(test, func(writer http.ResponseWriter, request *http.Request) {
		if request.Header.Get("Authorization") != "Bearer sample" || request.URL.RawQuery != "" {
			test.Error("authorization")
		}
		if count.Add(1) == 1 {
			http.Redirect(writer, request, "/sensitive", 307)
			return
		}
		http.Error(writer, "sensitive", 401)
	})
	for _, expected := range []error{HTTPError(307), ErrRevoked, ErrRevoked} {
		if _, err := client.State(test.Context()); err != expected {
			test.Fatal(err)
		}
	}
	if count.Load() != 2 {
		test.Fatal("request after revocation")
	}
}

func TestWatchRecovers(test *testing.T) {
	var attempts atomic.Int32
	client := fixture(test, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api/sessions/s/messages/page":
			fmt.Fprint(writer, `{"messages":[{"id":"final"}],"total":1,"nextBefore":null}`)
			return
		case "/api/events":
			writer.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(writer, "event: state\r\ndata: {\r\ndata: \"sessions\":[]}\r\n\r\n")
		default:
			writer.Header().Set("Content-Type", "text/event-stream")
			if attempts.Add(1) == 1 {
				fmt.Fprint(writer, ": ping\n\n")
				return
			}
			fmt.Fprint(writer, "data: {\"type\":\"start\"}\n\ndata: {\"type\":\"text-delta\",\"delta\":\"ok\"}\n\ndata: [DONE]\n\n")
		}
		writer.(http.Flusher).Flush()
		<-request.Context().Done()
	})
	for pass := 0; pass < 2; pass++ {
		ctx, cancel := context.WithTimeout(test.Context(), 5*time.Second)
		seen := map[string]bool{}
		err := client.Watch(ctx, "s", func(event Event) {
			if event.Kind != "history" || seen["done"] && event.Page.Total == 1 {
				seen[event.Kind] = true
			}
			if seen["history"] && seen["state"] {
				cancel()
			}
		})
		cancel()
		if err != context.Canceled || !seen["text-delta"] || pass == 0 && !seen["offline"] {
			test.Fatal(err, seen)
		}
	}
}

func TestSendOnce(test *testing.T) {
	started := make(chan struct{})
	client := fixture(test, func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(writer, "data: {\"type\":\"start\"}\n\n")
		writer.(http.Flusher).Flush()
		close(started)
		<-request.Context().Done()
	})
	ctx, cancel := context.WithTimeout(test.Context(), 3*time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() { finished <- client.Send(ctx, "s", "m", "test", nil, nil) }()
	select {
	case <-started:
	case err := <-finished:
		test.Fatalf("send returned before the stream started: %v", err)
	case <-ctx.Done():
		test.Fatal("send never started")
	}
	if err := client.Send(ctx, "s", "m", "test", nil, nil); err != ErrBusy {
		test.Fatal(err)
	}
	cancel()
	if err := <-finished; !errors.Is(err, context.Canceled) {
		test.Fatal(err)
	}
}

func TestLateHistory(test *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var count atomic.Int32
	client := fixture(test, func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api/sessions/s/messages/page":
			if count.Add(1) == 1 {
				close(started)
				select {
				case <-release:
				case <-request.Context().Done():
					return
				}
				fmt.Fprint(writer, `{"messages":[],"total":0}`)
				return
			}
			fmt.Fprint(writer, `{"messages":[{"id":"fresh"}],"total":1}`)
		case "/api/chat":
			writer.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(writer, "data: [DONE]\n\n")
		default:
			writer.Header().Set("Content-Type", "text/event-stream")
			writer.(http.Flusher).Flush()
			<-request.Context().Done()
		}
	})
	ctx, cancel := context.WithTimeout(test.Context(), 4*time.Second)
	defer cancel()
	finished := make(chan error, 1)
	go func() {
		finished <- client.Watch(ctx, "s", func(event Event) {
			if event.Page != nil {
				if event.Page.Total != 1 {
					test.Error("stale history")
				}
				cancel()
			}
		})
	}()
	select {
	case <-started:
	case <-ctx.Done():
		test.Fatal("no initial history")
	}
	if err := client.Send(ctx, "s", "m", "hello", nil, nil); err != nil {
		test.Fatal(err)
	}
	close(release)
	if err := <-finished; err != context.Canceled {
		test.Fatal(err)
	}
}

func TestHostRoutes(test *testing.T) {
	port := os.Getenv("PIDECK_CLIENT_TEST_PORT")
	if port == "" {
		test.Skip("run node --test tests/mobileClientHost.test.mjs")
	}
	upstream, err := url.Parse("http://127.0.0.1:" + port)
	if err != nil || upstream.Hostname() != "127.0.0.1" {
		test.Fatal("host port")
	}
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	client := fixture(test, proxy.ServeHTTP)
	ctx, cancel := context.WithTimeout(test.Context(), 10*time.Second)
	defer cancel()
	state, err := client.State(ctx)
	if err != nil || state["acpTools"] == nil || state["sessions"] == nil {
		test.Fatal("state", err)
	}
	page, err := client.History(ctx, "s", nil, 1)
	if err != nil || page.NextBefore == nil {
		test.Fatal("history", err)
	}
	page, err = client.History(ctx, "s", page.NextBefore, 1)
	if err != nil || page.NextBefore != nil || page.Messages[0]["id"] != "old" {
		test.Fatal("older page", err)
	}
	if _, err := client.CreateSession(ctx, "p", Object{"backend": "acp", "acpToolId": "tool"}); err != nil {
		test.Fatal("create", err)
	}
	target := Target{"s", "dsh:s", 1}
	if _, err := client.Runtime(ctx, target, "thinking", Object{"level": "high"}); err != nil {
		test.Fatal("thinking", err)
	}
	if _, err := client.Runtime(ctx, target, "permission", Object{"preset": "test"}); err != ErrRejected {
		test.Fatal("rejection", err)
	}
	if err := client.Respond(ctx, target, "req", Object{"confirmed": true}); err != nil {
		test.Fatal("response", err)
	}
	var reply string
	var sent bool
	seen := map[string]bool{}
	sendDone := make(chan error, 1)
	watchCtx, stopWatch := context.WithCancel(ctx)
	defer stopWatch()
	err = client.Watch(watchCtx, "s", func(event Event) {
		seen[event.Kind] = true
		if !sent && event.Kind == "connected" && event.SessionID == "s" {
			sent = true
			go func() {
				sendDone <- client.Send(ctx, "s", "mobile-1", "hello", []Image{{"image/png", []byte("png")}}, func(frame Event) {
					if frame.Kind == "text-delta" {
						reply += frame.Data["delta"].(string)
					}
				})
			}()
		}
		if seen["done"] && seen["state"] && seen["history"] {
			stopWatch()
		}
	})
	if err != context.Canceled || !seen["text-delta"] {
		test.Fatal("watch", err, seen)
	}
	if err := <-sendDone; err != nil || reply != "world" {
		test.Fatal("chat", err, reply)
	}
}
