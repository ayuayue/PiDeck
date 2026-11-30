//go:build !js && !android && !ios

package workbench

import (
	"reflect"
	"testing"

	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
)

func TestGitChangeRowsKeepFoldedFolders(t *testing.T) {
	for _, tt := range []struct {
		name      string
		paths     []string
		collapsed map[string]bool
		budget    int
		want      []string
		drawn     int
	}{
		{"root", []string{"src/a.go", "src/b.go"}, map[string]bool{"src": true}, 1, []string{"src/"}, 0},
		{"compressed", []string{"src/app/lib/a.ts", "src/app/lib/b.ts"}, map[string]bool{"src/app/lib": true}, 1, []string{"src/app/lib/"}, 0},
		{"ancestor", []string{"src/app/lib/a.ts", "src/other/readme"}, map[string]bool{"src/app/lib": true}, 2,
			[]string{"src/", "src/app/lib/", "src/other/", "src/other/readme"}, 1},
		{"only-folded-children", []string{"src/a/one", "src/b/two"}, map[string]bool{"src/a": true, "src/b": true}, 1,
			[]string{"src/", "src/a/", "src/b/"}, 0},
		{"truncated-open-folder", []string{"a/one", "b/two"}, nil, 1, []string{"a/", "a/one"}, 1},
		{"folded-within-row-budget", []string{"a/one", "b/two"}, map[string]bool{"b": true}, 1, []string{"a/", "a/one", "b/"}, 1},
		{"folded-outside-row-budget", []string{"a/one", "b/two", "c/three"}, map[string]bool{"c": true}, 1, []string{"a/", "a/one"}, 1},
		{"zero-budget", []string{"src/a.go"}, map[string]bool{"src": true}, 0, nil, 0},
	} {
		t.Run(tt.name, func(t *testing.T) {
			a, _ := newGitBlameTestApp(t, "")
			var files []gitFile
			for _, path := range tt.paths {
				files = append(files, gitFile{Path: path, X: ' ', Y: 'M'})
			}
			a.git.collapsed.Set(tt.collapsed)
			rows, drawn := a.gitFileRows(a.cx, files, true, tt.collapsed, false, tt.budget)
			if got := gitChangeRowPaths(t, rows); !reflect.DeepEqual(got, tt.want) || drawn != tt.drawn {
				t.Fatalf("rows=%v drawn=%d, want %v/%d", got, drawn, tt.want, tt.drawn)
			}
			if len(rows) > tt.budget+2 {
				t.Fatalf("%d rows exceed budget %d + 2", len(rows), tt.budget)
			}
			// Invoke the actual row action, then render again: a folded row
			// must remain an available way to reach its hidden files.
			if tt.name == "root" || tt.name == "compressed" {
				row := rows[0].(core.View)
				row.OnPress(core.PressEvent{})
				rows, drawn = a.gitFileRows(a.cx, files, true, a.git.collapsed.GetUntracked(), false, 4)
				if drawn != len(files) || len(rows) != len(files)+1 {
					t.Fatalf("reopened rows=%v drawn=%d, want folder and %d files", gitChangeRowPaths(t, rows), drawn, len(files))
				}
			}
		})
	}
}

func gitChangeRowPaths(t *testing.T, rows []core.Node) []string {
	t.Helper()
	var paths []string
	for _, row := range rows {
		switch row := row.(type) {
		case core.View:
			paths = append(paths, row.Label+"/")
		case base.ContextMenu:
			paths = append(paths, row.Trigger.(core.View).Label)
		default:
			t.Fatalf("unexpected row %T", row)
		}
	}
	return paths
}
