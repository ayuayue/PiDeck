//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

// These tests exercise native windows and real Pi processes. With
// PIDECK_TEST_EXISTING_PI set, run go tool nsgo test -target windows
// -run '^TestNativePiOnboarding' -timeout 8m ./internal/workbench.
func TestNativePiOnboardingExisting(t *testing.T) {
	existing := os.Getenv("PIDECK_TEST_EXISTING_PI")
	if nsgotest.Target() == "" || existing == "" {
		t.Skip("set PIDECK_TEST_EXISTING_PI to an absolute Pi path and run on a native target")
	}
	if !filepath.IsAbs(existing) {
		t.Fatal("PIDECK_TEST_EXISTING_PI must be an absolute path")
	}
	testNativePiOnboarding(t, filepath.Clean(existing))
}

func TestNativePiOnboardingClean(t *testing.T) {
	if nsgotest.Target() == "" || os.Getenv("PIDECK_TEST_EXISTING_PI") == "" {
		t.Skip("run the opted-in native Pi onboarding tests to download Pi")
	}
	testNativePiOnboarding(t, "")
}

func testNativePiOnboarding(t *testing.T, existing string) {
	t.Helper()
	root := t.TempDir()
	appDir, piDir := filepath.Join(root, "app"), filepath.Join(root, "agent")
	for _, dir := range []string{appDir, piDir} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PIDECK_V2_HOME", appDir)
	t.Setenv("PIDECK_V2_LANG", "zh-CN")
	t.Setenv("PIDECK_V2_PI_CONFIG", piDir)
	t.Setenv("PI_CODING_AGENT_DIR", piDir)
	t.Setenv("PI_CODING_AGENT_SESSION_DIR", filepath.Join(root, "external-sessions"))
	t.Setenv("PI_OFFLINE", "1")
	t.Setenv("PI_TELEMETRY", "0")
	t.Setenv("HOME", root)
	t.Setenv("USERPROFILE", root)
	t.Setenv("APPDATA", filepath.Join(root, "roaming"))
	for _, variable := range os.Environ() {
		name, _, _ := strings.Cut(variable, "=")
		if strings.HasSuffix(name, "_API_KEY") || strings.HasSuffix(name, "_TOKEN") ||
			strings.HasPrefix(name, "AWS_") || name == "GOOGLE_APPLICATION_CREDENTIALS" {
			t.Setenv(name, "")
		}
	}
	search := []string{"/usr/bin", "/bin"}
	if runtime.GOOS == "windows" {
		system := os.Getenv("SystemRoot")
		search = []string{filepath.Join(system, "System32"), system}
	}
	if existing != "" {
		search = append([]string{filepath.Dir(existing)}, search...)
	}
	t.Setenv("PATH", strings.Join(search, string(os.PathListSeparator)))
	if existing == "" {
		if found, err := resolvePi(); err == nil {
			t.Fatalf("clean PATH resolved %s", found)
		}
	} else if found, _, err := probePi("", ""); err != nil || found != existing {
		t.Fatalf("existing Pi probe = %q, %v, want %q", found, err, existing)
	}

	const prompt, reply = "PiDeck first-run check", "PiDeck first-run reply received"
	const testKey = "first-run-local-demo"
	requests := make(chan struct{}, 1)
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body json.RawMessage
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer "+testKey ||
			json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body) != nil || !strings.Contains(string(body), prompt) {
			http.Error(w, "unexpected fixture request", http.StatusBadRequest)
			return
		}
		select {
		case requests <- struct{}{}:
		default:
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"id\":\"first-run\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"fixture-1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":%q},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n", reply)
	}))
	defer model.Close()
	models := fmt.Sprintf(`{"providers":{"fixture":{"api":"openai-completions","baseUrl":%q,"models":[{"id":"fixture-1","name":"First-run fixture","contextWindow":32000,"maxTokens":1024}]}}}`, model.URL+"/v1")
	if err := os.WriteFile(filepath.Join(piDir, "models.json"), []byte(models), 0o600); err != nil {
		t.Fatal(err)
	}
	if existing != "" {
		if err := replaceAuthKey("fixture", testKey); err != nil {
			t.Fatal(err)
		}
	}
	settings := `{"scanPi":false,"telemetryEnabled":false,"autoModelCatalog":false,"theme":"light","sidebarOpen":true}`
	if err := os.WriteFile(filepath.Join(appDir, "config.json"), []byte(settings), 0o600); err != nil {
		t.Fatal(err)
	}

	var a *app
	t.Cleanup(closeAllPi)
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		return a.view()
	}, nsgotest.Size(1280, 860))
	t.Cleanup(a.closeDiag)
	screen.WaitUntil(25*time.Second, func() bool { return a.env.GetUntracked().Probed })
	if existing == "" {
		screen.WaitFor("id:welcome-install-pi", 5*time.Second)
		shot(screen, "pi-onboarding/01-clean-welcome")
		started := time.Now()
		screen.Press("id:welcome-install-pi")
		screen.WaitUntil(5*time.Minute+15*time.Second, func() bool {
			return a.env.GetUntracked().PiManaged || a.piInstall.GetUntracked().Error != ""
		})
		info := a.env.GetUntracked()
		if !info.PiManaged || info.PiPath != managedPiPath(appDir) || info.PiVersion == "" {
			t.Fatalf("Pi installation failed: %s, path %q, version %q", a.piInstall.GetUntracked().Error, info.PiPath, info.PiVersion)
		}
		if _, err := resolvePi(); err == nil {
			t.Fatal("install exposed Pi through the host's automatic search paths")
		}
		reopened := probeLocalPi(envInfo{AppDir: appDir}, "")
		if reopened.PiError != "" || reopened.PiPath != info.PiPath || reopened.PiVersion != info.PiVersion {
			t.Fatalf("installed Pi could not be rediscovered: %+v", reopened)
		}
		t.Logf("installed Pi %s in %s", info.PiVersion, time.Since(started).Round(time.Second))
	} else {
		info := a.env.GetUntracked()
		if info.PiError != "" || info.PiPath != existing || info.PiManaged || screen.Exists("id:welcome-install-pi") {
			t.Fatalf("existing Pi was not reused: %+v", info)
		}
		shot(screen, "pi-onboarding/03-existing-welcome")
		screen.Press("id:welcome-chat")
		t.Logf("reused Pi %s", info.PiVersion)
	}

	screen.WaitFor("id:composer", 15*time.Second)
	if existing == "" {
		screen.WaitFor("id:chat-pi-credentials", 50*time.Second)
		shot(screen, "pi-onboarding/05-clean-credentials-entry")
		screen.Press("id:chat-pi-credentials")
		screen.WaitFor("id:auth-add-custom", 5*time.Second)
		screen.Press("id:auth-add-custom")
		screen.Type("id:auth-provider", "fixture")
		screen.Type("id:auth-key-input", testKey)
		screen.Press("id:auth-key-save")
		screen.WaitForGone("id:auth-key", 5*time.Second)
		screen.WaitFor("id:auth-delete-fixture", 8*time.Second)
		screen.Press("id:pane-tab-close-settings")
	}
	screen.Press("id:model-picker")
	screen.WaitFor("role:option First-run fixture", 50*time.Second)
	screen.Press("role:option First-run fixture")
	screen.Type("id:composer", prompt)
	screen.WaitUntil(5*time.Second, func() bool { return screen.Enabled("id:composer-send") })
	screen.Press("id:composer-send")
	screen.WaitFor("id:chat-transcript >> text:"+reply, 45*time.Second)
	select {
	case <-requests:
	default:
		t.Fatal("reply did not come through the fixture model")
	}
	if existing == "" {
		shot(screen, "pi-onboarding/02-clean-first-reply")
	} else {
		if _, err := os.Stat(managedPiBase(appDir)); !os.IsNotExist(err) {
			t.Fatalf("existing Pi run touched the installer directory: %v", err)
		}
		shot(screen, "pi-onboarding/04-existing-first-reply")
	}
	screen.Press("id:rail-settings")
	screen.Press("id:settings-tab-env")
	screen.WaitFor("id:pi-version", 8*time.Second)
	source := "自动检测本机程序"
	if existing == "" {
		source = "由 PiDeck 安装"
	}
	screen.Find("text:" + source)
}
