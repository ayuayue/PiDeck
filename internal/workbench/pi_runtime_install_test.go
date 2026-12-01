//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestPinPiReleaseLock(t *testing.T) {
	const release = "1.7.0"
	const tarball = "https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.7.0.tgz"
	// The upstream release lock is made before its own packages are published.
	const lock = `{"lockfileVersion":3,"packages":{"node_modules/@earendil-works/pi-coding-agent":{
		"version":"1.7.0","resolved":"` + tarball + `","dependencies":{"fixture":"1.0.0"}
	}}}`
	published := []piReleasePackage{{Name: piNpmPackage, Version: release, Tarball: tarball, Integrity: "sha512-published"}}
	data, err := pinPiReleaseLock([]byte(lock), release, published)
	if err != nil {
		t.Fatal(err)
	}
	var pinned struct {
		LockfileVersion int
		Packages        map[string]struct {
			Integrity    string
			Dependencies map[string]string
		}
	}
	if err := json.Unmarshal(data, &pinned); err != nil {
		t.Fatal(err)
	}
	entry := pinned.Packages["node_modules/"+piNpmPackage]
	if pinned.LockfileVersion != 3 || entry.Integrity != published[0].Integrity || entry.Dependencies["fixture"] != "1.0.0" {
		t.Fatalf("invalid pinned lock: %s", data)
	}
	for _, changed := range []string{
		strings.Replace(lock, tarball, tarball+".other", 1),
		strings.Replace(lock, `"dependencies":`, `"integrity":"sha512-different","dependencies":`, 1),
	} {
		if _, err := pinPiReleaseLock([]byte(changed), release, published); err == nil {
			t.Fatal("accepted a lock that conflicts with the published package")
		}
	}
}
