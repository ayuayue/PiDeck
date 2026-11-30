//go:build !js && !android && !ios

package workbench

import (
	"crypto/subtle"
	"net"
	"net/http"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// A listener belongs to one pi process. It is never mounted on the LAN
// service. The token and current project trust both gate each request.
func (a *app) startPrivateTools(s *session, server *mcp.Server, enabled func() bool) (url, token string, stop func(), err error) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", "", nil, err
	}
	address := listener.Addr().String()
	secret := newSessionID() + newSessionID()
	mcpHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{Stateless: true, JSONResponse: true})
	httpServer := &http.Server{ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 100 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != address || r.URL.Path != "/mcp" || r.Header.Get("Origin") != "" ||
				subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+secret)) != 1 {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			allowed := false
			if !a.withUI(func() {
				ws := a.workspaceFor(s.Target, s.WS)
				allowed = a.byID[s.ID] == s && !s.deleting && enabled() && ws != nil && a.projectTrusted(ws)
			}) || !allowed {
				http.Error(w, "project tools are not enabled", http.StatusForbidden)
				return
			}
			r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
			mcpHandler.ServeHTTP(w, r)
		})}
	go func() { _ = httpServer.Serve(listener) }()
	return "http://" + address + "/mcp", secret, func() { _ = httpServer.Close() }, nil
}
