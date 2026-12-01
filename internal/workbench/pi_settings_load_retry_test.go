//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPiSettingsLoadPreservesFailedEdit(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	path := filepath.Join(dir, "settings.json")
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"original"}`)
	a, posts := piSettingsLoadTestApp(t)
	settings, err := readPiSettings()
	if err != nil {
		t.Fatal(err)
	}
	a.piSet = settings
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	a.setPiSetting("defaultModel", "chosen")
	configWrites.Wait()
	nextPiSettingsLoadPost(t, posts)()
	if a.piSetErr == "" {
		t.Fatal("fixture save did not fail")
	}
	result := a.piSet.saveResult
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	writePiSettingsLoadFile(t, dir, `{"defaultModel":"original","external":true}`)
	a.loadPiSettings()
	nextPiSettingsLoadPost(t, posts)()
	if a.piSet.Values["defaultModel"] != "chosen" || a.piSetErr == "" || a.piSet.saveResult != result {
		t.Fatal("reload lost the failed edit and its retry state")
	}
	a.updatePiSettings(func(*piSettings) {})
	configWrites.Wait()
	nextPiSettingsLoadPost(t, posts)()
	root := readPiRetryRoot(t, path)
	if root["defaultModel"] != "chosen" || root["external"] != true {
		t.Fatalf("retry saved %+v", root)
	}
}
