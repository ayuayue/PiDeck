//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
)

const (
	piInstallerURL = "https://pi.dev/api/installer/releases/"
	piNpmPackage   = "@earendil-works/pi-coding-agent"
)

var (
	piInstallName   = regexp.MustCompile(`^install-[0-9]+$`)
	piStableVersion = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
)

func piLauncherName() string {
	if runtime.GOOS == "windows" {
		return "pi.cmd"
	}
	return "pi"
}

func managedPiBase(appDir string) string {
	return filepath.Join(appDir, "runtime", "pi")
}

func managedPiPath(appDir string) string {
	if appDir == "" {
		return ""
	}
	base := managedPiBase(appDir)
	raw, err := os.ReadFile(filepath.Join(base, "current"))
	name := strings.TrimSpace(string(raw))
	if err != nil || !piInstallName.MatchString(name) {
		return ""
	}
	return filepath.Join(base, name, "bin", piLauncherName())
}

func managedPiInstallDir(piPath string) string {
	if !filepath.IsAbs(piPath) || filepath.Base(piPath) != piLauncherName() || filepath.Base(filepath.Dir(piPath)) != "bin" {
		return ""
	}
	dir := filepath.Dir(filepath.Dir(piPath))
	if !piInstallName.MatchString(filepath.Base(dir)) || filepath.Base(filepath.Dir(dir)) != "pi" ||
		filepath.Base(filepath.Dir(filepath.Dir(dir))) != "runtime" {
		return ""
	}
	return dir
}

// Read Pi's own managed layout so the CLI, provider registry, and auth SDK
// all follow the version selected by Pi's self-update command.
func managedPiReleaseDir(piPath string) string {
	if !filepath.IsAbs(piPath) || filepath.Base(filepath.Dir(piPath)) != "bin" {
		return ""
	}
	root := filepath.Join(filepath.Dir(filepath.Dir(piPath)), "install")
	raw, err := os.ReadFile(filepath.Join(root, "current-version"))
	version := strings.TrimSpace(string(raw))
	if err != nil || !piStableVersion.MatchString(version) {
		return ""
	}
	return filepath.Join(root, "releases", version)
}

func installManagedPi(ctx context.Context, appDir string, progress func(string)) (path, version string, err error) {
	dist, ok := piNodeDistributions[runtime.GOOS+"/"+runtime.GOARCH]
	if !ok {
		return "", "", errors.New(apptext.T("此平台请手动安装 Pi。"))
	}
	if appDir == "" {
		return "", "", errors.New(apptext.T("无法打开数据目录"))
	}
	base, err := filepath.Abs(managedPiBase(appDir))
	if err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(base, 0o700); err != nil {
		return "", "", err
	}
	// Keep the last working installation visible until the new one passes
	// verification. Each attempt owns its files, including on retry.
	dir, err := os.MkdirTemp(base, "install-")
	if err != nil {
		return "", "", err
	}
	published := false
	defer func() {
		if !published {
			_ = os.RemoveAll(dir)
		}
	}()

	if err := installPiNode(ctx, dir, dist); err != nil {
		return "", "", err
	}
	progress(apptext.T("正在安装 Pi…"))
	version, err = installPiRelease(ctx, dir, filepath.Join(base, "npm-cache"))
	if err != nil {
		return "", "", err
	}
	path, err = writeManagedPiLauncher(dir, version)
	if err != nil {
		return "", "", err
	}
	progress(apptext.T("正在验证 Pi…"))
	_, actual, err := probePiWithExecutable("", "", path)
	if err != nil {
		return "", "", err
	}
	if version != actual {
		return "", "", fmt.Errorf("Pi --version: %q (expected %s)", actual, version)
	}
	if err := ctx.Err(); err != nil {
		return "", "", err
	}
	if err := writeFileAtomic(filepath.Join(base, "current"), []byte(filepath.Base(dir)+"\n"), 0o600); err != nil {
		return "", "", err
	}
	published = true
	return path, version, nil
}

type piReleasePackage struct {
	Name, Version, Tarball, Integrity string
}

func installPiRelease(ctx context.Context, dir, cache string) (string, error) {
	const limit = 1 << 20
	var metadata struct {
		SchemaVersion int                `json:"schemaVersion"`
		Version       string             `json:"version"`
		Packages      []piReleasePackage `json:"packages"`
	}
	raw, err := readPiReleaseArtifact(ctx, piInstallerURL+"latest", limit)
	if err != nil {
		return "", err
	}
	if err := json.Unmarshal(raw, &metadata); err != nil {
		return "", err
	}
	version := metadata.Version
	if metadata.SchemaVersion != 1 || !piStableVersion.MatchString(version) {
		return "", errors.New("invalid Pi release metadata")
	}
	release := filepath.Join(dir, "install", "releases", version)
	if err := os.MkdirAll(release, 0o700); err != nil {
		return "", err
	}
	for _, name := range []string{"package.json", "package-lock.json"} {
		data, err := readPiReleaseArtifact(ctx, piInstallerURL+version+"/"+name, limit)
		if err != nil {
			return "", err
		}
		if name == "package-lock.json" {
			data, err = pinPiReleaseLock(data, version, metadata.Packages)
			if err != nil {
				return "", err
			}
		}
		if err := os.WriteFile(filepath.Join(release, name), data, 0o600); err != nil {
			return "", err
		}
	}
	cmd := exec.CommandContext(ctx, piNodePath(dir), piNpmPath(dir), "ci", "--ignore-scripts", "--omit=dev", "--include=optional",
		"--no-audit", "--no-fund", "--min-release-age=0", "--loglevel=error", "--cache", cache, "--registry", "https://registry.npmjs.org/",
		"--userconfig", filepath.Join(release, "user.npmrc"), "--globalconfig", filepath.Join(release, "global.npmrc"))
	cmd.Dir = release
	for _, entry := range append(cmd.Environ(), appProxy.env()...) {
		key, _, _ := strings.Cut(entry, "=")
		key = strings.ToUpper(key)
		if key != "NODE_OPTIONS" && key != "NODE_PATH" && !strings.HasPrefix(key, "NPM_CONFIG_") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	hideWindow(cmd)
	log := &ringBuffer{limit: 16 << 10}
	cmd.Stdout, cmd.Stderr = log, log
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", fmt.Errorf("npm ci: %w %s", err, viewkit.FirstLine(strings.TrimSpace(log.String()), 240))
	}
	return version, nil
}

// Pi generates its installer lockfile before its own tarballs are published.
// Add the published integrity values while preserving npm's dependency graph.
func pinPiReleaseLock(data []byte, version string, published []piReleasePackage) ([]byte, error) {
	var lock map[string]json.RawMessage
	if err := json.Unmarshal(data, &lock); err != nil {
		return nil, err
	}
	var entries map[string]json.RawMessage
	if err := json.Unmarshal(lock["packages"], &entries); err != nil {
		return nil, err
	}
	verified := false
	for _, pkg := range published {
		name := "node_modules/" + pkg.Name
		data := entries[name]
		if data == nil {
			continue
		}
		var entry struct{ Version, Resolved, Integrity string }
		if err := json.Unmarshal(data, &entry); err != nil {
			return nil, err
		}
		if pkg.Version != version || entry.Version != version || pkg.Tarball == "" || entry.Resolved != pkg.Tarball ||
			pkg.Integrity == "" || (entry.Integrity != "" && entry.Integrity != pkg.Integrity) {
			return nil, fmt.Errorf("Pi release lockfile does not match published package %s", pkg.Name)
		}
		verified = verified || pkg.Name == piNpmPackage
		if entry.Integrity == "" {
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(data, &fields); err != nil {
				return nil, err
			}
			fields["integrity"], _ = json.Marshal(pkg.Integrity)
			entries[name], _ = json.Marshal(fields)
		}
	}
	if !verified {
		return nil, errors.New("Pi release lockfile is missing the published coding agent")
	}
	lock["packages"], _ = json.Marshal(entries)
	return json.Marshal(lock)
}

func openPiDownload(ctx context.Context, client *http.Client, url string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("%s: HTTP %d", req.URL.Host, res.StatusCode)
	}
	return res.Body, nil
}

func readPiReleaseArtifact(ctx context.Context, url string, limit int64) ([]byte, error) {
	body, err := openPiDownload(ctx, appHTTPClient, url)
	if err != nil {
		return nil, err
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if int64(len(data)) > limit {
		return nil, errors.New("Pi release artifact is too large")
	}
	return data, err
}
