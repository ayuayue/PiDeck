package client

import (
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"runtime"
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

func TestDesktopExchange(test *testing.T) {
	base, code, err := ParseInvite(os.Getenv("PIDECK_TEST_INVITE"))
	if err != nil || base != "https://desktop.example.ts.net" {
		test.Fatal("invite")
	}
	upstream, err := url.Parse("http://127.0.0.1:" + os.Getenv("PIDECK_TEST_PORT"))
	if err != nil || upstream.Hostname() != "127.0.0.1" {
		test.Fatal("test upstream")
	}
	proxy := httptest.NewTLSServer(httputil.NewSingleHostReverseProxy(upstream))
	defer proxy.Close()
	waitForTestProxy(test, proxy)
	pairing := New(Credentials{BaseURL: proxy.URL})
	pairing.http.Transport = proxy.Client().Transport
	credentials, err := pairing.pair(test.Context(), code, "Go test phone")
	if err != nil {
		test.Fatal(err)
	}
	phone := New(credentials)
	phone.http.Transport = proxy.Client().Transport
	if state, err := phone.State(test.Context()); err != nil || state["sessions"] == nil {
		test.Fatal("state", err)
	}
	if _, err := phone.Post(test.Context(), "/api/pair/revoke", nil); err != nil {
		test.Fatal(err)
	}
	if _, err := phone.State(test.Context()); err != ErrRevoked {
		test.Fatal("revoke", err)
	}
}
