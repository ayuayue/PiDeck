//go:build windows && !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
)

func tailcatPlatformCandidates() []string {
	var candidates []string
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		winget := filepath.Join(local, "Microsoft", "WinGet")
		candidates = append(candidates, filepath.Join(winget, "Links", "tailcat.exe"))
		packages, _ := filepath.Glob(filepath.Join(winget, "Packages", "Tailscale.tailcat_*", "tailcat.exe"))
		candidates = append(candidates, packages...)
	}
	return candidates
}
