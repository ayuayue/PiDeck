package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/andybalholm/brotli"
)

type buildInvocation struct {
	Args           []string
	GOFLAGS        string
	AndroidRuntime bool
}

// Run a stand-in Go executable so tests exercise the real subprocess boundary
// without compiling application targets or using platform packaging tools.
func TestMain(m *testing.M) {
	if log := os.Getenv("PIDECK_TEST_BUILD_LOG"); log != "" {
		if err := recordBuildInvocation(log); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func recordBuildInvocation(log string) error {
	args := os.Args[1:]
	androidRuntime := strings.TrimSuffix(strings.ToLower(filepath.Base(os.Args[0])), ".exe") != "go"
	if androidRuntime {
		if args[0] == "-3" {
			args = args[1:]
		}
		if len(args) < 2 || filepath.ToSlash(args[0]) != "scripts/nsgo_android.py" {
			return fmt.Errorf("unexpected Android wrapper command: %q", args)
		}
		args = append([]string{"tool", "nsgo"}, args[1:]...)
	}
	if len(args) < 5 || strings.Join(args[:4], " ") != "tool nsgo build -target" {
		return fmt.Errorf("unexpected build command: %q", args)
	}
	call := buildInvocation{Args: args, GOFLAGS: os.Getenv("GOFLAGS"), AndroidRuntime: androidRuntime}
	f, err := os.OpenFile(log, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	err = json.NewEncoder(f).Encode(call)
	f.Close()
	if err != nil {
		return err
	}
	target := args[4]
	if target == os.Getenv("PIDECK_TEST_FAIL_TARGET") {
		return fmt.Errorf("requested %s failure", target)
	}
	dir := filepath.Join("dist", "PiDeck-2.0.0-"+target)
	files := map[string]string{"PiDeck": "desktop binary"}
	if target == "web" {
		files = map[string]string{
			"index.html": "<html>current web client</html>",
			"app.wasm":   "current wasm client", "app.wasm.gz": "unused gzip",
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for name, data := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644); err != nil {
			return err
		}
	}
	if strings.HasPrefix(target, "android_") {
		if err := os.MkdirAll(filepath.Join("dist", "releases"), 0o755); err != nil {
			return err
		}
		name := "pideck-2.0.0-" + strings.ReplaceAll(target, "_", "-") + ".apk"
		return os.WriteFile(filepath.Join("dist", "releases", name), []byte("APK fixture"), 0o644)
	}
	return nil
}

func buildFixture(t *testing.T) (*helper, func() []buildInvocation) {
	t.Helper()
	python := "python3"
	if runtime.GOOS == "windows" {
		python = "py"
	}
	return buildFixtureWith(t, python, false)
}

// buildFixtureWith installs stand-ins for go and the given Python command;
// isolated drops the real PATH so host-installed Python cannot mask a lookup bug.
func buildFixtureWith(t *testing.T, python string, isolated bool) (*helper, func() []buildInvocation) {
	t.Helper()
	root := t.TempDir()
	bin := t.TempDir()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(executable)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"go", python} {
		if name == "" {
			continue
		}
		if err := os.WriteFile(filepath.Join(bin, exeName(name)), data, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	log := filepath.Join(root, "build.jsonl")
	if isolated {
		t.Setenv("PATH", bin)
	} else {
		t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	t.Setenv("PIDECK_TEST_BUILD_LOG", log)
	t.Setenv("PIDECK_TEST_FAIL_TARGET", "")
	t.Setenv("GOFLAGS", "-mod=readonly")
	h := &helper{root: root, name: "PiDeck", version: "2.0.0"}
	return h, func() []buildInvocation {
		t.Helper()
		data, err := os.ReadFile(log)
		if err != nil {
			t.Fatal(err)
		}
		var calls []buildInvocation
		dec := json.NewDecoder(bytes.NewReader(data))
		for {
			var call buildInvocation
			if err := dec.Decode(&call); err == io.EOF {
				break
			} else if err != nil {
				t.Fatal(err)
			}
			calls = append(calls, call)
		}
		return calls
	}
}

func TestDesktopBuildIncludesWeb(t *testing.T) {
	for _, target := range releaseTargets {
		t.Run(target, func(t *testing.T) {
			h, calls := buildFixture(t)
			h.buildTarget(target)
			assertDesktopWebBuild(t, h, calls(), target)
		})
	}
}

func TestAllDesktopBuildsShareWeb(t *testing.T) {
	h, calls := buildFixture(t)
	h.buildAll()
	got := calls()
	if len(got) != len(releaseTargets)+1 || got[0].Args[4] != "web" {
		t.Fatalf("build commands = %+v, want one Web build and six desktop builds", got)
	}
	for i, target := range releaseTargets {
		if call := got[i+1]; call.Args[4] != target || !strings.Contains(call.GOFLAGS, "-tags=webassets") {
			t.Errorf("desktop command = %+v, want %s with embedded Web", call, target)
		}
	}
}

func TestDesktopPackRefreshesWeb(t *testing.T) {
	h, calls := buildFixture(t)
	site := filepath.Join(h.root, "webassets", "site")
	if err := os.MkdirAll(site, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(site, "index.html"), []byte("stale web client"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := h.pack("linux_x64"); err != nil {
		t.Fatal(err)
	}
	assertDesktopWebBuild(t, h, calls(), "linux_x64")
	if !exists(filepath.Join(h.root, "dist", h.releaseName("linux_x64", "-portable.zip"))) {
		t.Fatal("portable package was not created")
	}
}

func TestDesktopBuildStopsOnWebFailure(t *testing.T) {
	for _, action := range []string{"build", "pack", "all"} {
		t.Run(action, func(t *testing.T) {
			h, calls := buildFixture(t)
			t.Setenv("PIDECK_TEST_FAIL_TARGET", "web")
			switch action {
			case "build":
				if err := h.buildTarget("windows_x64"); err == nil {
					t.Fatal("build succeeded after Web build failure")
				}
			case "pack":
				if err := h.pack("windows_x64"); err == nil {
					t.Fatal("pack succeeded after Web build failure")
				}
			case "all":
				h.buildAll()
			}
			got := calls()
			if len(got) != 1 || got[0].Args[4] != "web" {
				t.Fatalf("commands after Web failure = %+v, want Web build only", got)
			}
		})
	}
}

func TestWebWASMBudgetRequiresCompressedWASM(t *testing.T) {
	if err := checkWebWASMBudget(t.TempDir()); err == nil {
		t.Fatal("budget check passed with no compressed Wasm")
	}
}

func TestDesktopBuildEnforcesEmbeddedWASMBudget(t *testing.T) {
	for _, tc := range []struct {
		name      string
		size      int
		wantError bool
	}{
		{name: "at budget", size: 12582912},
		{name: "over budget", size: 12582913, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, calls := buildFixture(t)
			site := filepath.Join(h.root, "dist", h.name+"-"+h.version+"-web")
			if err := os.MkdirAll(site, 0o755); err != nil {
				t.Fatal(err)
			}
			// A precompressed asset accompanies the wasm produced by the build fixture.
			if err := os.WriteFile(filepath.Join(site, "extra.wasm.br"), make([]byte, tc.size), 0o644); err != nil {
				t.Fatal(err)
			}
			err := h.buildTarget("linux_x64")
			if !tc.wantError {
				if err != nil {
					t.Fatal(err)
				}
				assertDesktopWebBuild(t, h, calls(), "linux_x64")
				return
			}
			if err == nil || !strings.Contains(err.Error(), "extra.wasm.br") || !strings.Contains(err.Error(), "12582913") {
				t.Errorf("build error = %v, want oversized asset and byte count", err)
			}
			if got := calls(); len(got) != 1 || got[0].Args[4] != "web" {
				t.Errorf("build commands = %+v, want Web build only", got)
			}
		})
	}
}

func TestAndroidArm64CommandUsesMatchingRuntime(t *testing.T) {
	h, calls := buildFixture(t)
	if err := h.android("arm64"); err != nil {
		t.Fatal(err)
	}
	got := calls()
	if len(got) != 1 || !got[0].AndroidRuntime || got[0].Args[4] != "android_arm64" {
		t.Fatalf("ARM64 command = %+v, want only the matching Java runtime build", got)
	}
}

func TestAndroidRuntimeFailureIsReturned(t *testing.T) {
	h, calls := buildFixture(t)
	t.Setenv("PIDECK_TEST_FAIL_TARGET", "android_arm64")
	if err := h.android("arm64"); err == nil {
		t.Fatal("Android command hid a runtime build failure")
	}
	got := calls()
	if len(got) != 1 || !got[0].AndroidRuntime {
		t.Fatalf("commands after failure = %+v, want failed matching runtime build only", got)
	}
}

func TestAndroidBuildFindsPythonWithoutLauncher(t *testing.T) {
	// mise / uv / scoop installs on Windows ship python.exe but no py launcher.
	h, calls := buildFixtureWith(t, "python", true)
	if err := h.android("arm64"); err != nil {
		t.Fatal(err)
	}
	if got := calls(); len(got) != 1 || !got[0].AndroidRuntime || got[0].Args[4] != "android_arm64" {
		t.Fatalf("ARM64 command = %+v, want the Java runtime build through python", got)
	}
}

func TestAndroidBuildReportsMissingPython(t *testing.T) {
	h, _ := buildFixtureWith(t, "", true)
	err := h.android("arm64")
	if err == nil || !strings.Contains(err.Error(), "Python 3") {
		t.Fatalf("error = %v, want a missing Python 3 hint", err)
	}
}

func TestAndroidBuildUsesMatchingRuntime(t *testing.T) {
	for _, target := range []string{"android_arm64", "android_x64"} {
		t.Run(target, func(t *testing.T) {
			h, calls := buildFixture(t)
			h.buildTarget(target)
			got := calls()
			if len(got) != 1 || !got[0].AndroidRuntime {
				t.Fatalf("Android build commands = %+v, want the matching Java runtime wrapper", got)
			}
		})
	}
}

func TestClientBuildSkipsWebEmbedding(t *testing.T) {
	for _, target := range []string{"android_arm64", "android_x64", "ios_simulator", "web"} {
		t.Run(target, func(t *testing.T) {
			h, calls := buildFixture(t)
			h.buildTarget(target)
			got := calls()
			if len(got) != 1 || got[0].Args[4] != target || strings.Contains(got[0].GOFLAGS, "webassets") {
				t.Fatalf("client build commands = %+v, want only %s without Web embedding", got, target)
			}
		})
	}
}

func assertDesktopWebBuild(t *testing.T, h *helper, calls []buildInvocation, target string) {
	t.Helper()
	if len(calls) != 2 || calls[0].Args[4] != "web" || calls[1].Args[4] != target {
		t.Fatalf("build commands = %+v, want Web then %s", calls, target)
	}
	if calls[0].GOFLAGS != "-mod=readonly" || calls[1].GOFLAGS != "-mod=readonly -tags=webassets" {
		t.Fatalf("build flags = (%q, %q), want Web unembedded and desktop embedded", calls[0].GOFLAGS, calls[1].GOFLAGS)
	}
	site := filepath.Join(h.root, "webassets", "site")
	index, err := os.ReadFile(filepath.Join(site, "index.html"))
	if err != nil || string(index) != "<html>current web client</html>" {
		t.Fatalf("embedded index = %q, %v, want fresh Web client", index, err)
	}
	compressed, err := os.ReadFile(filepath.Join(site, "app.wasm.br"))
	if err != nil {
		t.Fatal(err)
	}
	wasm, err := io.ReadAll(brotli.NewReader(bytes.NewReader(compressed)))
	if err != nil || string(wasm) != "current wasm client" {
		t.Fatalf("embedded wasm = %q, %v", wasm, err)
	}
	for _, name := range []string{"app.wasm", "app.wasm.gz"} {
		if exists(filepath.Join(site, name)) {
			t.Fatalf("unneeded Web asset %s was retained", name)
		}
	}
}
