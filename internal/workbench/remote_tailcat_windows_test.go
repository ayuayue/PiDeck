//go:build windows && !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
)

func TestTailcatWindowsFindsWinGetWithoutProcessPath(t *testing.T) {
	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	t.Setenv("PATH", t.TempDir())
	exe := filepath.Join(local, "Microsoft", "WinGet", "Packages", "Tailscale.tailcat_test", "tailcat.exe")
	// The application is already running when the installer creates the file.
	if got := findTool("tailcat", tailcatPlatformCandidates()); got == exe {
		t.Fatal("detected an executable before installation")
	}
	if err := os.MkdirAll(filepath.Dir(exe), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := findTool("tailcat", tailcatPlatformCandidates()); got != exe {
		t.Fatalf("WinGet installation with stale process PATH = %q, want %q", got, exe)
	}
}
