//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestExpandedFileTreeKeepsMountedRowsBounded(t *testing.T) {
	for _, scale := range []float32{1, 2} {
		t.Run(fmt.Sprintf("font%g", scale), func(t *testing.T) {
			root := filepath.Join(t.TempDir(), "project")
			var a *app
			screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
				cx.SetTheme(viewkit.Theme())
				a = &app{cx: cx, langRev: core.NewSignal(cx, 0), activeID: core.NewSignal(cx, ""), activeWS: core.NewSignal(cx, ""),
					workspaces: core.NewSignalFunc(cx, []*workspace(nil), nil), files: newFileTree(cx),
					filesQuery: core.NewSignal(cx, ""), filesRev: core.NewSignal(cx, 0), reduceEffects: core.NewSignal(cx, true)}
				a.files.root.Set(root)
				for directory := range 7 {
					name := fmt.Sprintf("dir-%02d", directory)
					path := filepath.Join(root, name)
					a.files.dirs[root] = append(a.files.dirs[root], fileEntry{Name: name, Path: path, Dir: true})
					a.files.expanded[path] = true
					for file := range 400 {
						name := fmt.Sprintf("file-%02d-%03d.txt", directory, file)
						a.files.dirs[path] = append(a.files.dirs[path], fileEntry{Name: name, Path: filepath.Join(path, name)})
					}
					// The real reader uses the folder's path for its limit sentinel.
					a.files.dirs[path] = append(a.files.dirs[path], fileEntry{Name: "…", Path: path})
				}
				a.files.rebuild()
				return a.drawerFiles()
			}, nsgotest.Size(420, 600), nsgotest.Environment(core.Environment{OS: core.OSWindows, Idiom: core.IdiomDesktop, FontScale: scale, ReduceMotion: true}))
			checkBudget := func() {
				t.Helper()
				count := len(screen.QueryMounted("id:file-row"))
				if count == 0 || count > 100 {
					t.Fatalf("expanded 2814-node file tree mounts %d rows, want 1..100", count)
				}
				t.Logf("file tree nodes=%d, mounted rows=%d", len(a.files.nodes.GetUntracked()), count)
			}
			if got := len(a.files.nodes.GetUntracked()); got != 2814 {
				t.Fatalf("expanded tree lost directory entries: %d", got)
			}
			checkBudget()
			viewport := screen.Find("id:files-scroll").Bounds()
			if nsgotest.Target() == "windows" {
				screen.DragAt("id:files-scroll", core.Point{X: viewport.Size.Width - 6, Y: 6}, core.Point{Y: viewport.Size.Height - 12})
				v := screen.Find("id:files-scroll")
				if remaining := v.Content.Height - v.Bounds().Size.Height - v.Offset.Y; remaining > 1 {
					screen.Scroll("id:files-scroll", remaining)
				}
			} else {
				v := screen.Find("id:files-scroll")
				screen.ScrollTo("id:files-scroll", core.Point{Y: max(0, v.Content.Height-v.Bounds().Size.Height)})
				screen.Settle()
			}
			last := screen.WaitFor("id:file-row >> text:file-06-399.txt", 5*time.Second).Parent.Bounds()
			if last.Origin.Y < viewport.Origin.Y-1 || last.Origin.Y+last.Size.Height > viewport.Origin.Y+viewport.Size.Height+1 ||
				last.Origin.X+last.Size.Width > viewport.Origin.X+viewport.Size.Width-viewkit.PanelInset+1 {
				t.Fatalf("last file is not readable inside its viewport: row=%v viewport=%v", last, viewport)
			}
			checkBudget()
			if len(screen.Query("id:file-row >> text:…")) != 1 {
				t.Fatal("the final directory's limit sentinel lost its separate row")
			}
			if scale == 2 {
				shot(screen, "ui-audit/file-tree-large")
			}
			if nsgotest.Target() == "windows" {
				screen.DragAt("id:files-scroll", core.Point{X: viewport.Size.Width - 6, Y: viewport.Size.Height - 6}, core.Point{Y: 12 - viewport.Size.Height})
			} else {
				screen.ScrollTo("id:files-scroll", core.Point{})
				screen.Settle()
			}
			screen.Press("id:file-row >> text:dir-00")
			if a.files.expanded[filepath.Join(root, "dir-00")] || len(a.files.nodes.GetUntracked()) != 2413 {
				t.Fatal("recycled directory row did not collapse its own children")
			}
			checkBudget()
			screen.Press("id:file-row >> text:dir-00")
			if !a.files.expanded[filepath.Join(root, "dir-00")] || len(a.files.nodes.GetUntracked()) != 2814 {
				t.Fatal("directory disclosure did not reopen its cached children")
			}
			checkBudget()
			screen.Press("id:files-collapse")
			if len(a.files.nodes.GetUntracked()) != 7 {
				t.Fatal("collapse all did not return to the seven root folders")
			}
			checkBudget()
			// Lists retain hidden spare cells; only root folders may remain visible.
			visible := screen.Query("id:file-row")
			if len(visible) == 0 || len(visible) > 7 {
				t.Fatalf("collapsed tree has %d visible rows, want 1..7", len(visible))
			}
			for _, row := range visible {
				if !strings.HasPrefix(row.Props.Label, "dir-") {
					t.Fatalf("collapsed tree still displays a file row: %q", row.Props.Label)
				}
			}
		})
	}
}
