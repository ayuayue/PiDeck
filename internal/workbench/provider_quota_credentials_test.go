//go:build !js && !android && !ios

package workbench

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestProviderQuotaDoesNotBorrowOpenAIKey(t *testing.T) {
	built, screen, sess := startNativeSurfaceApp(t)
	t.Setenv("OPENAI_API_KEY", "unrelated-fixture-key")
	t.Setenv("ISOLATED_QUOTA_FIXTURE_API_KEY", "")
	t.Setenv("ISOLATED_QUOTA_FIXTURE_KEY", "")
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		io.WriteString(w, `{"balance":42,"unit":"USD"}`)
	}))
	defer server.Close()
	const id = "isolated-quota-fixture"
	if err := saveUsageProbeConfig(id, usageProbeConfig{Enabled: usageProbeTestEnabled(), Template: "general", BaseURL: server.URL + "/v1"}); err != nil {
		t.Fatal(err)
	}
	onNativeUI(t, screen, built, func() {
		built.cfg.PiExecutable = filepath.Join(t.TempDir(), "missing-pi")
		sess.model.Set(modelInfo{Provider: id, ID: "model"})
		sess.usageOpen.Set(true)
	})
	screen.WaitUntil(5*time.Second, func() bool { return built.quotaFor(id).view.GetUntracked().Loaded })
	onNativeUI(t, screen, built, func() {
		v := built.quotaFor(id).view.GetUntracked()
		if v.Problem == "" || v.Result.Summary != "" || requests.Load() != 0 {
			t.Errorf("provider without its own credential issued %d requests or displayed account data", requests.Load())
		}
	})
}
