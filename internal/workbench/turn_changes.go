//go:build !js && !android && !ios

package workbench

import (
	"path/filepath"
	"strconv"
	"strings"

	"github.com/nsgo-dev/nsgo/ui/chat"
)

// fileChange is derived only from recorded tool results. Patch keeps every
// edit in execution order, not a diff against the current working tree.
type fileChange struct {
	Path    string
	Added   int
	Removed int
	Count   int
	Patch   string
	Missing int // successful edits whose original diff was not recorded
}

func turnChanges(t turn) []fileChange {
	var out []fileChange
	at := map[string]int{}
	appendChange := func(c fileChange) {
		key := filepath.Clean(c.Path)
		ix, ok := at[key]
		if !ok {
			ix = len(out)
			at[key] = ix
			out = append(out, fileChange{Path: c.Path})
		}
		out[ix].Added += c.Added
		out[ix].Removed += c.Removed
		out[ix].Count += c.Count
		out[ix].Missing += c.Missing
		if c.Patch != "" {
			out[ix].Patch += strings.TrimRight(c.Patch, "\n") + "\n"
		}
	}
	var visit func(toolRun, map[string]bool)
	visit = func(run toolRun, covered map[string]bool) {
		mutation := run.Action == "编辑" || run.Action == "写入" || run.Action == "删除" || run.Action == "移动"
		files := recordedFilePatches(run.Diff)
		// A failed wrapper can still retain successful children's edits.
		if len(files) > 0 && (run.Status == chat.Completed && !run.IsError || !mutation && run.Status == chat.Failed && len(run.NestedRuns) > 0) {
			retained := make(map[string]bool, len(covered)+len(files))
			for path := range covered {
				retained[path] = true
			}
			for _, file := range files {
				path := filepath.Clean(file.Path)
				if !covered[path] {
					appendChange(file)
				}
				retained[path] = true
			}
			covered = retained
		} else if !run.IsError && run.Status == chat.Completed && mutation {
			paths := run.filePaths
			if len(paths) == 0 && run.Detail != "" && !strings.HasSuffix(run.Detail, "…") && !strings.Contains(run.Detail, " 等 ") {
				paths = []string{run.Detail}
			}
			for _, path := range paths {
				if !covered[filepath.Clean(path)] {
					appendChange(fileChange{Path: path, Added: run.Added, Removed: run.Removed, Count: 1, Missing: 1})
				}
			}
		}
		// Skip only retained paths; unrecorded siblings must remain visible.
		for _, nested := range run.NestedRuns {
			visit(nested, covered)
		}
	}
	for _, step := range t.Steps {
		for _, run := range step.Tools {
			visit(run, nil)
		}
	}
	return out
}

// recordedFilePatches splits standard unified patches without mistaking a
// removed/added line resembling ---/+++ for a file header inside a hunk.
func recordedFilePatches(patch string) []fileChange {
	lines := strings.SplitAfter(patch, "\n")
	var out []fileChange
	start, oldLeft, newLeft := -1, 0, 0
	var file fileChange
	flush := func(end int) {
		if start >= 0 && file.Path != "" && file.Count > 0 {
			file.Patch = strings.Join(lines[start:end], "")
			out = append(out, file)
		}
	}
	for i, raw := range lines {
		line := strings.TrimRight(raw, "\r\n")
		if oldLeft > 0 || newLeft > 0 {
			switch {
			case strings.HasPrefix(line, "-"):
				oldLeft--
				file.Removed++
			case strings.HasPrefix(line, "+"):
				newLeft--
				file.Added++
			case strings.HasPrefix(line, " "):
				oldLeft--
				newLeft--
			}
			continue
		}
		if strings.HasPrefix(line, "--- ") && i+1 < len(lines) && strings.HasPrefix(lines[i+1], "+++ ") {
			flush(i)
			before := diffPathValue("+++ " + strings.TrimPrefix(line, "--- "))
			path := diffPathValue(lines[i+1])
			if strings.HasPrefix(before, "a/") && strings.HasPrefix(path, "b/") {
				path = strings.TrimPrefix(path, "b/")
			} else if path == "/dev/null" {
				path = strings.TrimPrefix(before, "a/")
			}
			start, file = i, fileChange{Path: path}
		}
		if start >= 0 && strings.HasPrefix(line, "@@ ") {
			fields := strings.Fields(line)
			if len(fields) >= 4 {
				oldLeft, newLeft = patchRangeCount(fields[1]), patchRangeCount(fields[2])
				file.Count = 1
			}
		}
	}
	flush(len(lines))
	return out
}

func patchRangeCount(field string) int {
	if _, count, ok := strings.Cut(field, ","); ok {
		n, _ := strconv.Atoi(count)
		return max(0, n)
	}
	return 1
}
