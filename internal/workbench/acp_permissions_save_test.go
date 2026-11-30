//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func TestACPPresetPermissionsSaveInPlace(t *testing.T) {
	home := t.TempDir()
	st, err := newStore(home)
	if err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		cx.SetTheme(viewkit.Theme())
		a = &app{cx: cx, st: st, lifetime: t.Context(), toaster: ui.NewToaster(cx),
			acpManageOpen: core.NewSignal(cx, false), acpPresetSel: core.NewSignal(cx, ""), acpPresetTab: core.NewSignal(cx, "launch"),
			acpEditID: core.NewSignal(cx, ""), acpEditName: core.NewSignal(cx, ""), acpEditCommand: core.NewSignal(cx, ""),
			acpEditArgs: core.NewSignal(cx, ""), acpEditEnv: core.NewSignal(cx, ""), acpEditBypass: core.NewSignal(cx, false),
			acpManageErr: core.NewSignal(cx, ""), acpManager: core.NewSignalFunc(cx, acpManagerSnapshot{}, nil),
			acpInstalling: core.NewSignal(cx, ""), acpManageBusy: core.NewSignal(cx, false),
		}
		a.openACPPresetManager()
		return core.View{Style: ui.FillRest, Children: []core.Node{a.acpPresetManagerDialog()}}
	}, nsgotest.Size(1200, 800))
	screen.WaitFor("id:acp-preset-row-claude", 5*time.Second)
	screen.Press("id:acp-preset-row-claude")
	screen.Press("id:acp-preset-tab-access")
	if !screen.Exists("id:acp-preset-save") {
		t.Fatal("permissions page has no in-place save action")
	}
	screen.Press("id:acp-preset-bypass")
	screen.WaitFor("id:acp-preset-unsaved", time.Second)
	screen.Press("id:acp-preset-tab-launch")
	screen.Press("id:acp-preset-tab-access")
	if !screen.Find("id:acp-preset-bypass").Props.Checked {
		t.Fatal("switching pages lost the unsaved permission")
	}
	path := filepath.Join(home, "acp", "presets.json")
	if err := os.MkdirAll(path, 0o700); err != nil {
		t.Fatal(err)
	}
	screen.Press("id:acp-preset-save")
	screen.WaitFor("id:acp-preset-error", 5*time.Second)
	if !screen.Exists("id:acp-preset-unsaved") || !screen.Find("id:acp-preset-bypass").Props.Checked {
		t.Fatal("failed save lost the permission draft or its unsaved state")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	screen.Press("id:acp-preset-save")
	screen.WaitUntil(5*time.Second, func() bool {
		raw, err := os.ReadFile(path)
		var file acpPresetFile
		return err == nil && json.Unmarshal(raw, &file) == nil && len(file.Presets) == 1 && file.Presets[0].BypassPermissions
	})
	screen.WaitForGone("id:acp-preset-unsaved", 5*time.Second)
	if nsgotest.Target() != "" {
		screen.Screenshot("ui-audit/acp-permissions-save")
	}
	// Closing an unsaved change must leave the previously saved setting intact.
	screen.Press("id:acp-preset-bypass")
	screen.Press("id:acp-preset-close")
	screen.Post(a.openACPPresetManager)
	screen.WaitFor("id:acp-preset-row-claude", 5*time.Second)
	screen.Press("id:acp-preset-row-claude")
	screen.Press("id:acp-preset-tab-access")
	if !screen.Find("id:acp-preset-bypass").Props.Checked {
		t.Fatal("closing an unsaved change persisted it")
	}
}
