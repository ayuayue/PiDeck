//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestStartupUsesPreparedNotificationHistory(t *testing.T) {
	for _, kind := range []string{"valid", "invalid", "too-many", "missing"} {
		t.Run(kind, func(t *testing.T) {
			fakeProviders(t)
			dir := t.TempDir()
			t.Setenv("PIDECK_V2_HOME", dir)
			st, err := newStore(dir)
			if err != nil {
				t.Fatal(err)
			}
			st.edit(func(c *config) { c.ScanPi = false; c.AutoModelCatalog = false })
			path := filepath.Join(dir, "notifications.yaml")
			raw := "- session: stored\n  title: Completed task\n  at: 2026-11-01T12:00:00Z\n"
			switch kind {
			case "invalid":
				raw = "invalid: [yaml"
			case "too-many":
				var data strings.Builder
				for i := 0; i <= notificationHistoryLimit; i++ {
					fmt.Fprintf(&data, "- session: saved-%d\n  title: Completed task\n  at: 2026-11-01T12:00:00Z\n", i)
				}
				raw = data.String()
			}
			if kind != "missing" {
				if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			h, next := editorIOTestHost(t)
			var prepared *appStoreResult
			loadAppStore(h.cx, dir, func(result *appStoreResult) { prepared = result })
			publish := next()
			if kind != "missing" {
				if err := os.Remove(path); err != nil {
					t.Fatal(err)
				}
			}
			publish()
			if prepared == nil || prepared.err != nil {
				t.Fatal("startup preparation did not finish")
			}
			var a *app
			nsgotest.Start(t, func(cx *core.Scope) core.Node {
				a = newAppWithStore(cx, prepared)
				return core.Text{Content: "prepared notifications"}
			})
			t.Cleanup(func() {
				closeAllPi()
				configWrites.Wait()
				sessionDraftWrites.Wait()
				a.closeDiag()
			})
			if a.notifications.file != path {
				t.Fatal("prepared history lost its save destination")
			}
			entries := a.notifications.entries.GetUntracked()
			if kind == "valid" {
				if len(entries) != 1 || entries[0].Session != "stored" || entries[0].Title != "Completed task" || entries[0].At.IsZero() {
					t.Fatalf("startup reread or lost prepared notifications: %+v", entries)
				}
			} else if len(entries) != 0 {
				t.Fatalf("bad or missing notification history did not degrade to empty: %+v", entries)
			}
		})
	}
}
