//go:build windows && !js && !android && !ios

package workbench

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestToolEnvironmentFindsNewInstallAndItsDependencies(t *testing.T) {
	oldDir, newDir := t.TempDir(), filepath.Join(t.TempDir(), "new install")
	t.Setenv("PATH", oldDir)
	t.Setenv("PIDECK_TOOL_TEST_DIR", newDir)
	if err := os.MkdirAll(newDir, 0700); err != nil {
		t.Fatal(err)
	}
	tool := filepath.Join(newDir, "pideck-fresh-tool.cmd")
	for name, content := range map[string]string{
		"pideck-fresh-tool.cmd":       "@echo off\r\ncall pideck-fresh-dependency.cmd\r\n",
		"pideck-fresh-dependency.cmd": "@echo fresh-install\r\n",
	} {
		if err := os.WriteFile(filepath.Join(newDir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := exec.LookPath("pideck-fresh-tool"); err == nil {
		t.Fatal("fixture is already visible in the process PATH")
	}
	env := windowsToolEnvironment([]string{"Path=" + oldDir, "TOKEN=preserved"}, []string{
		`Path=;. ;relative;"%PIDECK_TOOL_TEST_DIR%";`, "token=system-value", "NEW_INSTALL_VARIABLE=installed",
	})
	path, err := toolLookPath("pideck-fresh-tool", env)
	if err != nil || path != tool {
		t.Fatalf("newly registered tool = %q, %v, want %q", path, err, tool)
	}
	shim := batchCommand(path, nil)
	cmd := exec.CommandContext(t.Context(), filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe"), shim.Args[1:]...)
	cmd.SysProcAttr = shim.SysProcAttr
	cmd.Env = env
	cmd.Dir = oldDir
	hideWindow(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "fresh-install" {
		t.Fatalf("child could not find its newly installed dependency: %s, %v", out, err)
	}
	if !slices.Contains(env, "TOKEN=preserved") || slices.Contains(env, "token=system-value") ||
		!slices.Contains(env, "NEW_INSTALL_VARIABLE=installed") || os.Getenv("PATH") != oldDir {
		t.Fatal("refresh changed unrelated variables or the app process environment")
	}
	// An explicit path remains authoritative even when the refreshed PATH has
	// an executable with the same name.
	if _, err := toolLookPath(filepath.Join(oldDir, filepath.Base(tool)), env); err == nil {
		t.Fatal("missing explicit command fell back to a different installation")
	}
}

func TestACPProcessCommandRefreshesWindowsPath(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	cmd, err := acpProcessCommand(context.Background(), "cmd.exe", []string{"/d", "/c", "echo refreshed"})
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "refreshed" {
		t.Fatalf("ACP launch with stale PATH = %s, %v", out, err)
	}
	if _, err := toolLookPath("cmd.exe", cmd.Env); err != nil {
		t.Fatalf("ACP child did not inherit the refreshed PATH: %v", err)
	}
	script := filepath.Join(t.TempDir(), "installed-agent.cmd")
	if err := os.WriteFile(script, []byte("@echo batch-refreshed\r\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cmd, err = acpProcessCommand(t.Context(), script, nil)
	if err != nil {
		t.Fatal(err)
	}
	out, err = cmd.CombinedOutput()
	if err != nil || strings.TrimSpace(string(out)) != "batch-refreshed" {
		t.Fatalf("ACP batch launch with stale PATH = %s, %v", out, err)
	}
}
