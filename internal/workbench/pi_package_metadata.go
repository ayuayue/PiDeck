//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// npmPackageName drops a version only after the scoped name. Commands keep the
// original source; this identity is for matching catalog entries and links.
func npmPackageName(source string) string {
	name, ok := strings.CutPrefix(source, "npm:")
	if !ok {
		return ""
	}
	if i := strings.LastIndex(name, "@"); i > 0 {
		name = name[:i]
	}
	if !validPiInstallSource("npm:" + name) {
		return ""
	}
	return name
}

func piPackageHomepage(pkg piPackage) string {
	if safeResourceURL(pkg.Homepage) {
		return pkg.Homepage
	}
	if name := npmPackageName(pkg.Source); name != "" {
		return "https://www.npmjs.com/package/" + name
	}
	repo := strings.TrimPrefix(pkg.Source, "git:")
	repo = strings.TrimPrefix(repo, "https://")
	if strings.HasPrefix(repo, "github.com/") {
		repo, _, _ = strings.Cut(repo, "@")
		repo = strings.TrimSuffix(repo, ".git")
		link := "https://" + repo
		if safeResourceURL(link) {
			return link
		}
	}
	return ""
}

func safeResourceURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil
}

func piPackageTitle(pkg piPackage) string {
	if pkg.Name != "" {
		return pkg.Name
	}
	if name := npmPackageName(pkg.Source); name != "" {
		return name
	}
	return strings.TrimPrefix(pkg.Source, "git:")
}

// Only local metadata is read. Registry requests belong to the market, never
// to a settings row or render callback.
func readPiPackageMetadata(pkg piPackage) piPackage {
	if pkg.Path == "" {
		return pkg
	}
	f, err := os.Open(filepath.Join(pkg.Path, "package.json"))
	if err != nil {
		return pkg
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, (512<<10)+1))
	if err != nil || len(raw) > 512<<10 {
		return pkg
	}
	var meta struct {
		Name, Description, Version, Homepage string
		Repository                           json.RawMessage
	}
	if json.Unmarshal(raw, &meta) != nil {
		return pkg
	}
	pkg.Name, pkg.Description, pkg.Version = meta.Name, meta.Description, meta.Version
	if safeResourceURL(meta.Homepage) {
		pkg.Homepage = meta.Homepage
		return pkg
	}
	var repo string
	if json.Unmarshal(meta.Repository, &repo) != nil {
		var object struct{ URL string }
		if json.Unmarshal(meta.Repository, &object) == nil {
			repo = object.URL
		}
	}
	repo = strings.TrimSuffix(strings.TrimPrefix(repo, "git+"), ".git")
	if safeResourceURL(repo) {
		pkg.Homepage = repo
	}
	return pkg
}

func mergeResourceExtensions(list []extensionInfo, packages []piPackage) []extensionInfo {
	out := append([]extensionInfo(nil), list...)
	for _, pkg := range packages {
		found := false
		for i := range out {
			e := &out[i]
			if e.Source != pkg.Source || (e.Scope != "" && e.Scope != pkg.Scope) || (e.Scope == "" && pkg.Scope == "project") {
				continue
			}
			e.Package, e.Scope, e.Path, e.ProjectDir = true, pkg.Scope, pkg.Path, pkg.ProjectDir
			e.Name, e.Description, e.Version, e.Homepage = piPackageTitle(pkg), pkg.Description, pkg.Version, piPackageHomepage(pkg)
			found = true
			break
		}
		if !found {
			out = append(out, extensionInfo{Source: pkg.Source, Bare: pkg.Source, Path: pkg.Path, Scope: pkg.Scope,
				Package: true, Enabled: true, ProjectDir: pkg.ProjectDir, Name: piPackageTitle(pkg), Description: pkg.Description, Version: pkg.Version, Homepage: piPackageHomepage(pkg)})
		}
	}
	return out
}

func (a *app) loadResourcePackages() {
	if a.dataDir == "" {
		return
	}
	v := a.resourceBrowser()
	v.packagesGen++
	gen := v.packagesGen
	v.packagesBusy.Set(true)
	dir, piPath := a.dataDir, a.piPath()
	var args []string
	if project := a.piStoreProjectDir(); project != "" {
		dir = project
		args = append(args, "--approve")
	}
	go func() {
		list, err := readPiPackages(piPath, dir, args...)
		a.cx.Post(func() {
			if gen != v.packagesGen {
				return
			}
			v.packagesBusy.Set(false)
			r := a.resources.GetUntracked()
			if err != nil {
				r.PackageErr = err.Error()
			} else {
				r.Packages, r.PackageErr = list, ""
			}
			a.resources.Set(r)
		})
	}()
}
