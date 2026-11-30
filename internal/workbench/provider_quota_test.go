//go:build !js && !android && !ios

package workbench

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
)

func TestProviderQuotaCacheRefreshAndFailure(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	var requests atomic.Int32
	var fail atomic.Bool
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := requests.Add(1)
		if n == 1 {
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
		}
		if fail.Load() {
			w.WriteHeader(http.StatusUnauthorized)
			io.WriteString(w, "private-response")
			return
		}
		io.WriteString(w, `{"balance":12.5,"unit":"USD"}`)
	}))
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
		server.Close()
	}()
	const id = "quota-fixture"
	if err := saveUsageProbeConfig(id, usageProbeConfig{Enabled: usageProbeTestEnabled(), Template: "general", APIKey: "fixture-only-key", BaseURL: server.URL + "/v1", IntervalMinutes: intPtr(1)}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, built, func() {
		sess.model.Set(modelInfo{Provider: id, ID: "first"})
		sess.usageOpen.Set(true)
	})
	screen.WaitUntil(5*time.Second, func() bool { return requests.Load() == 1 })
	onNativeUI(t, screen, built, func() {
		built.refreshProviderQuota(id, true)
		if !built.quotaFor(id).view.GetUntracked().Busy {
			t.Error("in-flight query not marked busy")
		}
	})
	if requests.Load() != 1 {
		t.Error("in-flight provider query was duplicated")
	}
	close(release)
	screen.WaitFor("text:余额 12.50 USD", 5*time.Second)
	onNativeUI(t, screen, built, func() {
		built.refreshProviderQuota(id, false)
		// Models in the same provider share one reading.
		sess.model.Set(modelInfo{Provider: id, ID: "second"})
	})
	if requests.Load() != 1 {
		t.Error("fresh cache or same-provider model switch issued another query")
	}
	// The visible panel keeps refreshing beyond its first timeout.
	screen.Advance(61 * time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return requests.Load() >= 2 })
	screen.WaitFor("id:usage-account-updated", 5*time.Second)
	onNativeUI(t, screen, built, func() { sess.usageOpen.Set(false) })
	screen.Advance(61 * time.Second)
	if requests.Load() != 2 {
		t.Errorf("closed panel still polled: %d requests", requests.Load())
	}
	fail.Store(true)
	onNativeUI(t, screen, built, func() { sess.usageOpen.Set(true) })
	screen.WaitFor("text:用量接口返回 HTTP 401", 5*time.Second)
	screen.WaitFor("id:usage-account-stale", 5*time.Second)
	screen.Find("text:余额 12.50 USD")
	onNativeUI(t, screen, built, func() {
		v := built.quotaFor(id).view.GetUntracked()
		if v.Busy || !v.Loaded || !strings.Contains(v.Result.Summary, "12.50") || v.Updated.IsZero() || !v.Updated.Before(v.Checked) || strings.Contains(v.Problem, "private-response") {
			t.Errorf("failed refresh lost last success or its timestamp, or exposed private data: %+v", v)
		}
		built.refreshProviderQuota(id, false)
	})
	if requests.Load() != 3 {
		t.Errorf("failed readings did not participate in cache freshness: %d", requests.Load())
	}
	// Saving a disabled configuration invalidates old work and never queries.
	if err := saveUsageProbeConfig(id, usageProbeConfig{}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, built, func() { built.invalidateProviderQuota(id) })
	screen.WaitFor("text:用量查询未启用", 5*time.Second)
	if requests.Load() != 3 {
		t.Error("disabled provider made an account request")
	}
	screen.Press("id:usage-account-config")
	screen.WaitFor("id:provider-usage-enabled", 5*time.Second)
}

func TestProviderQuotaWindowsAndNarrowPanel(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	body, err := usageProbeDecodeJSON([]byte(`{"rate_limit":{"primary_window":{"used_percent":40,"limit_window_seconds":18000,"reset_at":1893456000},"secondary_window":{"used_percent":70,"limit_window_seconds":604800,"reset_at":1894060800}},"credits":{"balance":9.5}}`))
	if err != nil {
		t.Fatal(err)
	}
	values, ok := usageProbeParseCodex(body)
	if !ok || values.windows[0].resetsAt.Unix() != 1893456000 {
		t.Fatalf("Codex windows lost reset times: %+v", values)
	}
	result := usageProbeFormat(values)
	if !strings.Contains(result.Summary, "剩余 60.00%") || !strings.Contains(strings.Join(result.Details, "\n"), "剩余 9.50") {
		t.Fatalf("quota summary = %q", result.Summary)
	}
	onNativeUI(t, screen, built, func() {
		sess.model.Set(modelInfo{Provider: "codex-fixture", ID: "model"})
		built.quotaFor("codex-fixture").view.Set(providerQuotaView{Result: result, Loaded: true, Enabled: true, Checked: built.cx.Now()})
		sess.usageOpen.Set(true)
	})
	screen.Resize(780, 640)
	screen.WaitFor("id:usage-account-window-primary", 5*time.Second)
	screen.ScrollIntoView("id:usage-account-config")
	screen.Settle()
	viewport := screen.Find("id:usage-panel-scroll").Bounds()
	for _, id := range []string{"usage-account-provider", "usage-account-refresh", "usage-account-config", "usage-account-window-primary", "usage-account-window-secondary"} {
		b := screen.Find("id:" + id).Bounds()
		if b.Origin.X+b.Size.Width > viewport.Origin.X+viewport.Size.Width-core.Points(16)+1 {
			t.Errorf("%s overflows content inset: %v in %v", id, b, viewport)
		}
	}
	shot(screen, "comparison/usage-account-windows")
}

func TestProviderQuotaRemoteTargetSkipsLocalAccount(t *testing.T) {
	for _, kind := range []targetKind{targetWSL, targetSSH} {
		if node := (&app{}).providerQuotaNode(&session{Target: target{Kind: kind}}); node != nil {
			t.Errorf("remote target %v exposed the local provider account", kind)
		}
	}
}

func TestProviderQuotaDue(t *testing.T) {
	now := time.Unix(1000, 0)
	for _, tc := range []struct {
		name string
		view providerQuotaView
		want bool
	}{
		{"first-load", providerQuotaView{}, true},
		{"in-flight", providerQuotaView{Busy: true}, false},
		{"manual-only", providerQuotaView{Loaded: true}, false},
		{"fresh", providerQuotaView{Loaded: true, Checked: now, Interval: time.Minute}, false},
		{"failed-expired", providerQuotaView{Loaded: true, Problem: "failure", Checked: now.Add(-time.Minute), Interval: time.Minute}, true},
	} {
		if got := quotaDue(tc.view, now); got != tc.want {
			t.Errorf("%s due=%v want %v", tc.name, got, tc.want)
		}
	}
}
