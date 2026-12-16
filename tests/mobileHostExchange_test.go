package client

import (
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"testing"
)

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
