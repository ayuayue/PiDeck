//go:build !js && !android && !ios

package workbench

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestProviderQuotaInvalidationRejectsLateResponse(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	started, release, finished := make(chan struct{}), make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		io.WriteString(w, `{"balance":99,"unit":"USD"}`)
		close(finished)
	}))
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
		server.Close()
	}()
	const id = "late-quota-fixture"
	if err := saveUsageProbeConfig(id, usageProbeConfig{Enabled: usageProbeTestEnabled(), Template: "general", APIKey: "fixture-key", BaseURL: server.URL + "/v1"}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, built, func() {
		sess.model.Set(modelInfo{Provider: id, ID: "first"})
		sess.usageOpen.Set(true)
	})
	screen.WaitUntil(5*time.Second, func() bool {
		select {
		case <-started:
			return true
		default:
			return false
		}
	})
	if err := saveUsageProbeConfig(id, usageProbeConfig{}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, built, func() { built.invalidateProviderQuota(id) })
	screen.WaitFor("text:用量查询未启用", 5*time.Second)
	close(release)
	screen.WaitUntil(5*time.Second, func() bool {
		select {
		case <-finished:
			return true
		default:
			return false
		}
	})
	onNativeUI(t, screen, built, func() {
		v := built.quotaFor(id).view.GetUntracked()
		if v.Enabled || v.Busy || !v.Loaded || v.Result.Summary != "" || v.Problem != "" {
			t.Errorf("late response overwrote the disabled provider: %+v", v)
		}
		sess.model.Set(modelInfo{Provider: "another-fixture", ID: "model"})
	})
	screen.WaitFor("text:账户额度 · another-fixture", 5*time.Second)
	screen.WaitFor("text:用量查询未启用", 5*time.Second)
	if len(screen.Query("text:余额 99.00 USD")) != 0 {
		t.Error("switching provider reused another account's balance")
	}
}
