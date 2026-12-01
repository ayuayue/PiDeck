package client

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestMobileLocalRuntimeControls(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.local.mode.Set(true)
		return a.localRuntimePage(cx)
	}, nsgotest.Size(320, 568))
	if !app.Find("id:mobile-runtime-install").Props.Disabled {
		t.Fatal("install enabled before the native service binds")
	}
	a.applyLocalRuntime(localRuntimeStatus{Available: true})
	app.Settle()
	app.Press("id:mobile-runtime-install")
	var command struct {
		ID      int
		Action  string
		Content string
	}
	if err := json.Unmarshal([]byte(a.local.request.GetUntracked()), &command); err != nil || command.Action != "install" || command.ID != 1 {
		t.Fatalf("install request = %#v, %v", command, err)
	}
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Busy: true, RequestID: command.ID, Status: "45%"})
	app.Settle()
	app.Find("text:45%")
	app.Find("id:mobile-runtime-progress")
	if a.local.request.GetUntracked() != "" {
		t.Fatal("acknowledged command can replay on view remount")
	}
	a.localRuntimeAction("start", "")
	if a.local.sequence != 1 {
		t.Fatal("queued a second operation while installing")
	}
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Installed: true, Status: "Installed"})
	app.Settle()
	app.WaitForGone("id:mobile-runtime-progress", 5*time.Second)
	app.Press("id:mobile-runtime-start")
	if !strings.Contains(a.local.request.GetUntracked(), `"action":"start"`) {
		t.Fatal("start did not reach native bridge")
	}
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Installed: true, Error: "installation failed"})
	app.Settle()
	app.Find("text:installation failed")
}

func TestMobileLocalHostKeepsRemoteConnection(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		return a.localHostBar(cx)
	}, nsgotest.Size(320, 568))
	a.server.Set("http://desktop.example:8000")
	a.token.Set("remote-token")
	a.initProject.Set("remote-project")
	app.Press("id:mobile-host-local")
	a.server.Set("http://127.0.0.1:18789")
	a.token.Set("local-process-token")
	a.initProject.Set("local-project")
	a.saveLook()
	app.WaitUntil(3*time.Second, func() bool { return loadMobileSaved(a.cx).Local })
	saved := loadMobileSaved(a.cx)
	if saved.Server != "http://desktop.example:8000" || saved.Token != "remote-token" || saved.Project != "remote-project" || len(saved.Recent) != 0 {
		t.Fatalf("local connection leaked into saved remote configuration: server=%q project=%q recent=%d", saved.Server, saved.Project, len(saved.Recent))
	}
	app.Press("id:mobile-host-remote")
	if a.usingLocalHost() || a.server.GetUntracked() != "http://desktop.example:8000" || a.token.GetUntracked() != "remote-token" || a.initProject.GetUntracked() != "remote-project" {
		t.Fatal("switching back lost the remote connection or retained the local project")
	}
}

func TestMobileLocalRuntimeResumesInstalledEnvironmentOnce(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		return a.localRuntimePage(cx)
	}, nsgotest.Size(320, 568))
	a.chooseLocalHost(true)
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Busy: true})
	if !a.local.startNext || a.local.sequence != 0 {
		t.Fatal("auto start ran before native installation recovery finished")
	}
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Installed: true})
	app.Settle()
	if a.local.startNext || !a.local.connectNext || !strings.Contains(a.local.request.GetUntracked(), `"action":"start"`) {
		t.Fatal("installed environment was not started for automatic connection")
	}
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Installed: true, RequestID: 1, Error: "start failed"})
	app.Settle()
	if a.local.sequence != 1 || a.local.request.GetUntracked() != "" {
		t.Fatal("failed startup was retried without user action")
	}
}

func TestMobileLocalRuntimeCanCancelInstallation(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.local.mode.Set(true)
		return a.localRuntimePage(cx)
	}, nsgotest.Size(320, 568))
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Busy: true})
	app.Settle()
	app.Press("id:mobile-runtime-stop")
	if !strings.Contains(a.local.request.GetUntracked(), `"action":"stop"`) || a.local.connectNext {
		t.Fatal("installation could not be canceled before it marked the environment installed")
	}
}

func TestMobileLocalRuntimeBridgeRemountKeepsConnection(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		return a.localRuntimePage(cx)
	}, nsgotest.Size(320, 568))
	a.local.mode.Set(true)
	a.local.state.Set(localRuntimeStatus{Available: true, Installed: true, Ready: true})
	a.connected.Set(true)
	a.applyLocalRuntime(localRuntimeStatus{})
	app.Settle()
	if !a.connected.GetUntracked() {
		t.Fatal("remounting the native bridge disconnected a running local session")
	}
}

func TestMobileLocalRuntimeRejectsUntrustedConnection(t *testing.T) {
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	var a *mobileApp
	app := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newMobileApp(cx)
		a.local.mode.Set(true)
		a.local.connectNext = true
		return a.localRuntimePage(cx)
	}, nsgotest.Size(320, 568))
	a.applyLocalRuntime(localRuntimeStatus{Available: true, Ready: true, Connection: "https://untrusted.example"})
	app.Settle()
	if a.busy.GetUntracked() || a.client != nil || a.err.GetUntracked() == "" {
		t.Fatal("accepted a non-loopback runtime address")
	}
}
