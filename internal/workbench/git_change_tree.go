//go:build !js && !android && !ios

package workbench

import (
	"sort"
	"strings"
)

// gitChangeRows retains folder context while applying the visible file budget.
func gitChangeRows(files []gitFile, tree bool, collapsed map[string]bool, budget int) ([]gitChangeEntry, int) {
	if budget <= 0 {
		return nil, 0
	}
	if !tree {
		files = files[:min(len(files), budget)]
		entries := make([]gitChangeEntry, 0, len(files))
		for _, file := range files {
			entries = append(entries, gitChangeEntry{Path: file.Path, File: file})
		}
		return entries, len(entries)
	}
	entries := gitChangeTree(files, collapsed)
	kept := make([]gitChangeEntry, 0, min(len(entries), budget+2))
	var paths []string
	for _, entry := range entries {
		if len(kept) >= budget+2 {
			break
		}
		if entry.Dir {
			kept = append(kept, entry)
			continue
		}
		if len(paths) >= budget {
			break
		}
		paths = append(paths, entry.Path)
		kept = append(kept, entry)
	}
	for _, entry := range kept {
		if entry.Dir && collapsed[entry.Path] {
			paths = append(paths, entry.Path)
		}
	}
	var visible []gitChangeEntry
	drawn := 0
	for _, entry := range kept {
		if entry.Dir {
			if !collapsed[entry.Path] && !gitFolderReaches(entry.Path, paths) {
				continue
			}
		} else {
			drawn++
		}
		visible = append(visible, entry)
	}
	return visible, drawn
}

// gitFolderReaches reports whether a folder holds a retained file or folded row.
func gitFolderReaches(folder string, paths []string) bool {
	prefix := folder + "/"
	for _, p := range paths {
		if strings.HasPrefix(p, prefix) {
			return true
		}
	}
	return false
}

// gitChangeEntry is one row of the changes tree.
type gitChangeEntry struct {
	Path  string // the folder or file, from the repository root
	Name  string
	Dir   bool
	Depth int
	Count int // files under a folder
	File  gitFile
}

// gitChangeTree folds the changed paths into folders. A folded folder is a
// row of its own and hides what it holds.
func gitChangeTree(files []gitFile, collapsed map[string]bool) []gitChangeEntry {
	root := newGitChangeDir("", "")
	for _, f := range files {
		parts := strings.Split(strings.Trim(f.Path, "/"), "/")
		at := root
		for i, segment := range parts {
			if i == len(parts)-1 {
				at.files = append(at.files, gitChangeEntry{Path: f.Path, Name: segment, File: f})
				break
			}
			child, ok := at.dirs[segment]
			if !ok {
				child = newGitChangeDir(segment, strings.Join(parts[:i+1], "/"))
				at.dirs[segment] = child
			}
			at = child
		}
	}
	var out []gitChangeEntry
	var walk func(d *gitChangeDir, depth int)
	walk = func(d *gitChangeDir, depth int) {
		names := make([]string, 0, len(d.dirs))
		for name := range d.dirs {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			child := d.dirs[name]
			// Fold a chain of one-child folders into one row: "src/app" is
			// easier to scan than a row per level, and saves the room the
			// rows would take.
			label, path := child.name, child.path
			for len(child.files) == 0 && len(child.dirs) == 1 {
				next := child.onlyDir()
				label, path = label+"/"+next.name, next.path
				child = next
			}
			out = append(out, gitChangeEntry{Path: path, Name: label, Dir: true, Depth: depth, Count: child.count()})
			if !collapsed[path] {
				walk(child, depth+1)
			}
		}
		sorted := append([]gitChangeEntry(nil), d.files...)
		sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].Name < sorted[j].Name })
		for _, e := range sorted {
			e.Depth = depth
			out = append(out, e)
		}
	}
	walk(root, 0)
	return out
}

// gitChangeDir is one folder while the tree is built.
type gitChangeDir struct {
	name  string
	path  string
	dirs  map[string]*gitChangeDir
	files []gitChangeEntry
}

func newGitChangeDir(name, path string) *gitChangeDir {
	return &gitChangeDir{name: name, path: path, dirs: map[string]*gitChangeDir{}}
}

// count is how many changed files a folder holds.
func (d *gitChangeDir) count() int {
	n := len(d.files)
	for _, child := range d.dirs {
		n += child.count()
	}
	return n
}

// onlyDir is the sole subfolder of a folder with no files of its own.
func (d *gitChangeDir) onlyDir() *gitChangeDir {
	for _, child := range d.dirs {
		return child
	}
	return nil
}
