//go:build !js && !android && !ios

// pideck-mobile-host runs inside the optional Android Linux environment.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"example.com/pideck/internal/mobilehost"
)

func main() {
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func run() error {
	listen := flag.String("listen", "127.0.0.1:18789", "loopback address for the native client")
	data := flag.String("data", "", "app-owned persistent data directory")
	workspace := flag.String("workspace", "", "app-owned workspace directory")
	pi := flag.String("pi", "pi", "pi executable")
	extension := flag.String("phone-extension", "", "trusted Android phone tool extension")
	flag.Parse()
	host, _, err := net.SplitHostPort(*listen)
	if err != nil {
		return err
	}
	ip := net.ParseIP(host)
	if ip == nil || !ip.IsLoopback() {
		return errors.New("the mobile host must listen on a numeric loopback address")
	}
	h, err := mobilehost.New(context.Background(), mobilehost.Config{DataDir: *data, Workspace: *workspace, Token: os.Getenv("PIDECK_MOBILE_TOKEN"), Pi: *pi, PhoneExtension: *extension})
	if err != nil {
		return err
	}
	defer h.Close()
	listener, err := net.Listen("tcp", *listen)
	if err != nil {
		return err
	}
	server := &http.Server{Handler: h.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 20 * time.Second, WriteTimeout: 25 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	select {
	case err := <-done:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		stop, stopCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer stopCancel()
		if err := server.Shutdown(stop); err != nil {
			_ = server.Close()
			return fmt.Errorf("stop mobile HTTP host: %w", err)
		}
		return nil
	}
}
