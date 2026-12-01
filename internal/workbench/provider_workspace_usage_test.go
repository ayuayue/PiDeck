//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProviderWorkspaceUsageSharesSavedResultsButIsolatesDrafts(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	var balance, requests atomic.Int32
	var reject atomic.Bool
	balance.Store(12)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if reject.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		value := balance.Load()
		if r.URL.Path == "/draft" {
			value = 99
		}
		fmt.Fprintf(w, `{"balance":%d,"unit":"USD"}`, value)
	}))
	defer server.Close()
	if err := saveUsageProbeConfig("fixture", usageProbeConfig{Enabled: usageProbeTestEnabled(), Template: "general", APIKey: "fixture-only", BaseURL: server.URL + "/saved", ValuePath: "balance", CurrencyPath: "unit", IntervalMinutes: intPtr(0)}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
	screen.Press("id:models-tab-usage")
	screen.WaitFor("id:provider-quota-refresh-fixture", 5*time.Second)
	screen.Press("id:provider-quota-refresh-fixture")
	screen.WaitFor("text:余额 12.00 USD", 5*time.Second)
	screen.Press("id:provider-quota-config-fixture")
	screen.WaitFor("id:provider-usage-baseUrl", 5*time.Second)
	if !strings.Contains(screen.Find("id:provider-usage-result").Text, "余额 12.00 USD") {
		t.Fatal("usage editor did not reuse the overview's saved result")
	}
	if requests.Load() != 1 {
		t.Fatal("opening the usage editor sent an implicit request")
	}
	balance.Store(22)
	screen.Press("id:provider-balance")
	screen.WaitUntil(5*time.Second, func() bool {
		v := a.quotaFor("fixture").view.GetUntracked()
		return !v.Busy && v.Result.Summary == "余额 22.00 USD"
	})
	reject.Store(true)
	screen.Press("id:provider-balance")
	screen.WaitFor("text:显示上次成功结果（已过期）", 5*time.Second)
	if !strings.Contains(screen.Find("id:provider-usage-result").Text, "余额 22.00 USD") {
		t.Fatal("failed saved query dropped the last successful result")
	}
	reject.Store(false)
	screen.Clear("id:provider-usage-baseUrl")
	screen.Type("id:provider-usage-baseUrl", server.URL+"/draft")
	screen.Press("id:provider-balance")
	screen.WaitFor("text:余额 99.00 USD", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if v := a.quotaFor("fixture").view.GetUntracked(); v.Result.Summary != "余额 22.00 USD" {
			t.Errorf("testing a draft polluted the saved quota cache: %q", v.Result.Summary)
		}
	})
	cfg, _, err := loadUsageProbeConfig("fixture")
	if err != nil || cfg.BaseURL != server.URL+"/saved" {
		t.Fatal("testing a draft changed saved usage settings")
	}
	screen.Press("id:models-tab-usage")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitFor("id:provider-quota-summary-fixture", 5*time.Second)
	if got := screen.Find("id:provider-quota-summary-fixture").Text; got != "余额 22.00 USD" {
		t.Fatalf("overview differs from the saved query: %q", got)
	}
	if requests.Load() != 4 {
		t.Fatalf("navigation duplicated usage requests: %d", requests.Load())
	}
}
