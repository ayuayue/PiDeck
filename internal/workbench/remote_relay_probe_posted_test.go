//go:build !js && !android && !ios

package workbench

import (
	"context"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
)

func TestRelayProbeGuardsEntryAndPostedCompletion(t *testing.T) {
	address, started, requests := relayProbeServer(t, false)
	newAddress, newer, _ := relayProbeServer(t, true)
	screen, a, _ := relayProbeFixture(t, address)
	var probe *relayProbe
	screen.Post(func() { probe = newRelayProbe(a.cx) })
	screen.Settle()
	// Complete the real handshake, but hold its posted UI callback until the
	// address has changed away and back, and a newer request has started.
	go func() { (<-started).finish() }()
	complete := holdFormCompletion(t, screen, a, func() {
		a.testRelay(probe)
		a.testRelay(probe)
	})
	if probe.generation != 1 || requests.Load() != 1 {
		t.Fatalf("duplicate entry advanced generation to %d and sent %d requests", probe.generation, requests.Load())
	}
	screen.Post(func() {
		probe.invalidate()
		a.cfg.RemoteRelayURL = newAddress
		probe.invalidate()
		a.cfg.RemoteRelayURL = address
	})
	screen.Settle()
	complete()
	if screen.Exists("text:" + apptext.T("中继可用")) {
		t.Fatal("already posted success survived an address edit round trip")
	}
	screen.Post(func() {
		a.cfg.RemoteRelayURL = newAddress
		a.testRelay(probe)
	})
	screen.Settle()
	fresh := awaitRelayProbe(t, newer)
	complete()
	if !probe.busy.GetUntracked() {
		t.Fatal("stale callback cleared a newer request's busy state")
	}
	fresh.finish()
	screen.WaitFor("text:"+apptext.T("中继不可用"), 5*time.Second)
	if probe.busy.GetUntracked() {
		t.Fatal("current failure left the relay test busy")
	}
}

func TestProbeRelayCancelsPendingHandshake(t *testing.T) {
	address, started, _ := relayProbeServer(t, false)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- (&remoteHost{}).probeRelay(ctx, address) }()
	awaitRelayProbe(t, started)
	cancel()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("cancelled relay handshake succeeded")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("cancellation did not stop the pending relay handshake")
	}
}
