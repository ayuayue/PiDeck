//go:build !js && !android && !ios

package workbench

import (
	"context"
	"os"
	"path/filepath"
	"slices"

	"github.com/nsgo-dev/nsgo/core"
)

type quickOpenRecentSource struct {
	root  string
	paths []string
}

type quickOpenRecentFiles struct {
	root  string
	paths []string
}

// The dialog owns these reads: closing it or changing projects cancels the
// previous request. The worker receives its own recent-path snapshot.
func (a *app) quickOpenRecents(cx *core.Scope) *core.Resource[quickOpenRecentFiles] {
	return core.NewResource(cx, func() (quickOpenRecentSource, bool) {
		if !a.quickOpen.Get() {
			return quickOpenRecentSource{}, false
		}
		a.filesRev.Get()
		root := a.quickOpenRoot()
		return quickOpenRecentSource{root: root, paths: slices.Clone(a.cfg.RecentFiles)}, root != ""
	}, readQuickOpenRecents)
}

// readQuickOpenRecents checks recent files off the graph, including files
// outside the workspace index's bounded walk or skipped folders.
func readQuickOpenRecents(ctx context.Context, in quickOpenRecentSource, _ core.ResourceInfo) (quickOpenRecentFiles, error) {
	result := quickOpenRecentFiles{root: in.root}
	for _, p := range in.paths {
		if err := ctx.Err(); err != nil {
			return quickOpenRecentFiles{}, err
		}
		rel, err := filepath.Rel(in.root, p)
		if err != nil || rel == "." || !filepath.IsLocal(rel) {
			continue
		}
		if info, err := os.Stat(p); err != nil || info.IsDir() {
			continue
		}
		result.paths = append(result.paths, filepath.ToSlash(rel))
	}
	return result, nil
}
