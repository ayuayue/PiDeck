//go:build windows && !js && !android && !ios

package workbench

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

func toolEnvironment() []string {
	inherited := os.Environ()
	// Installers update the registry, but a running app keeps its original PATH.
	// Let Windows build the current user environment, including expansion of
	// newly installed variables referenced by PATH (such as NVM_SYMLINK).
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY|windows.TOKEN_DUPLICATE, &token); err != nil {
		return inherited
	}
	defer token.Close()
	fresh, err := token.Environ(false)
	if err != nil {
		return inherited
	}
	return windowsToolEnvironment(inherited, fresh)
}

func windowsToolEnvironment(inherited, registered []string) []string {
	env := make([]string, 0, len(inherited)+1)
	known := map[string]bool{}
	var inheritedPaths, paths []string
	for _, entry := range inherited {
		key, value, _ := strings.Cut(entry, "=")
		if strings.EqualFold(key, "PATH") {
			// Retain paths supplied by launchers such as version managers.
			inheritedPaths = append(inheritedPaths, value)
		} else {
			env = append(env, entry)
			known[strings.ToLower(key)] = true
		}
	}
	for _, entry := range registered {
		key, value, _ := strings.Cut(entry, "=")
		if strings.EqualFold(key, "PATH") {
			paths = append(paths, value)
		} else if !known[strings.ToLower(key)] {
			// Add new installer variables while retaining process-specific
			// credentials and configuration supplied by the app's launcher.
			env = append(env, entry)
			known[strings.ToLower(key)] = true
		}
	}
	paths = append(paths, inheritedPaths...)
	var dirs []string
	seen := map[string]bool{}
	for _, value := range paths {
		for _, dir := range filepath.SplitList(value) {
			expanded, err := registry.ExpandString(strings.TrimSpace(dir))
			if err != nil || !filepath.IsAbs(expanded) {
				continue
			}
			key := strings.ToLower(filepath.Clean(expanded))
			if !seen[key] {
				seen[key] = true
				dirs = append(dirs, expanded)
			}
		}
	}
	return append(env, "PATH="+strings.Join(dirs, string(os.PathListSeparator)))
}

func toolLookPath(command string, env []string) (string, error) {
	if strings.ContainsAny(command, `\/:`) {
		return exec.LookPath(command)
	}
	for _, entry := range env {
		key, value, _ := strings.Cut(entry, "=")
		if !strings.EqualFold(key, "PATH") {
			continue
		}
		for _, dir := range filepath.SplitList(value) {
			if !filepath.IsAbs(dir) {
				continue
			}
			if path, err := exec.LookPath(filepath.Join(dir, command)); err == nil {
				return path, nil
			}
		}
	}
	return "", &exec.Error{Name: command, Err: exec.ErrNotFound}
}
