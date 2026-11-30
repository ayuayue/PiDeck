//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPiPackageMetadataAndHomepage(t *testing.T) {
	for _, tc := range []struct{ source, name, home string }{
		{"npm:tool@1.2.3", "tool", "https://www.npmjs.com/package/tool"},
		{"npm:@scope/tool@2.0.0", "@scope/tool", "https://www.npmjs.com/package/@scope/tool"},
		{"git:github.com/alice/tool@main", "", "https://github.com/alice/tool"},
		{"--approve", "", ""},
	} {
		if got := npmPackageName(tc.source); got != tc.name {
			t.Errorf("npmPackageName(%q) = %q, want %q", tc.source, got, tc.name)
		}
		if got := piPackageHomepage(piPackage{Source: tc.source}); got != tc.home {
			t.Errorf("homepage(%q) = %q, want %q", tc.source, got, tc.home)
		}
	}
	for _, raw := range []string{"javascript:alert(1)", "file:///tmp/tool", "https://user:pass@example.com", "https:///missing"} {
		if safeResourceURL(raw) {
			t.Errorf("unsafe homepage %q was accepted", raw)
		}
	}
	if validPiPackageSource("--approve") {
		t.Fatal("a CLI option was accepted as a package")
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "package.json"), []byte(`{"name":"@team/tool","version":"1.2.3","description":"Useful tool","homepage":"javascript:bad","repository":{"url":"git+https://github.com/team/tool.git"}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	pkg := readPiPackageMetadata(piPackage{Source: "npm:@team/tool@1.2.3", Path: dir, Scope: "project", ProjectDir: "project-a"})
	if pkg.Name != "@team/tool" || pkg.Description != "Useful tool" || pkg.Version != "1.2.3" || pkg.Homepage != "https://github.com/team/tool" || pkg.ProjectDir != "project-a" {
		t.Fatalf("package metadata = %+v", pkg)
	}
}

func TestResourceExtensionsMergePreservesScopesAndDisabledState(t *testing.T) {
	list := []extensionInfo{{Source: "npm:tool", Bare: "npm:tool", Scope: "user", Package: true, Enabled: false}, {Source: "builtin:mcp", Bare: "builtin:mcp", Builtin: true, Enabled: true}}
	packages := []piPackage{
		{Source: "npm:tool", Scope: "user", Version: "1"},
		{Source: "npm:tool", Scope: "project", ProjectDir: "project-a", Version: "2"},
	}
	got := mergeResourceExtensions(list, packages)
	if len(got) != 3 || got[0].Enabled || got[0].Version != "1" || got[2].Scope != "project" || got[2].ProjectDir != "project-a" || got[2].Version != "2" {
		t.Fatalf("merged extensions = %+v", got)
	}
	if list[0].Version != "" {
		t.Fatal("merge mutated the resource report")
	}
}

func TestReadExtensionsFindsLocalFilesWithoutSettings(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	if err := os.MkdirAll(filepath.Join(dir, "extensions"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"local.mjs", "other.js", "types.d.ts"} {
		if err := os.WriteFile(filepath.Join(dir, "extensions", name), []byte("export {}"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	list, err := readExtensions()
	if err != nil || len(list) != 2 || !list[0].Local || !list[1].Local {
		t.Fatalf("local extensions = %+v, %v", list, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"packages":[{"source":"npm:team-tool","extensions":["*"]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	list, err = readExtensions()
	if err != nil || len(list) != 3 {
		t.Fatalf("object package source = %+v, %v", list, err)
	}
}
