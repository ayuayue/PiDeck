//go:build !js && !android && !ios

package workbench

import (
	"testing"
	"time"
)

func TestProviderWorkspaceConfigFileProtectsDraft(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
	screen.Press("id:provider-configure-fixture")
	screen.WaitFor("id:provider-key", 5*time.Second)
	screen.Type("id:provider-key", "draft-only")
	screen.Press("id:models-json-edit")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-cancel")
	onNativeUI(t, screen, a, func() {
		if a.activePane.GetUntracked() != paneSettings || !a.providerOpen.GetUntracked() || a.providerKeySig.GetUntracked() != "draft-only" {
			t.Error("canceling config file navigation lost the inline draft")
		}
	})
	screen.Press("id:models-json-edit")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitForGone("id:provider-dialog", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if a.providerOpen.GetUntracked() || a.providerManager.embedded.GetUntracked() || a.providerKeySig.GetUntracked() != "" {
			t.Error("leaving the manager retained an active editor or secret draft")
		}
	})
	cfg, _, _, err := readProviderConnection("fixture")
	if err != nil || cfg.APIKey != "" {
		t.Fatalf("opening the config file persisted the unsaved key: err=%v", err)
	}
}

func TestProviderWorkspaceRenameAndCloneStayInline(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "connection")
	})
	screen.WaitFor("id:provider-advanced", 5*time.Second)
	screen.Press("id:provider-advanced")
	screen.WaitFor("id:provider-rename-id", 5*time.Second)
	screen.Clear("id:provider-rename-id")
	screen.Type("id:provider-rename-id", "renamed")
	screen.Press("id:provider-rename-save")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitUntil(5*time.Second, func() bool {
		return a.providerID.GetUntracked() == "renamed" && !a.providerManager.loading.GetUntracked()
	})
	onNativeUI(t, screen, a, func() {
		if !a.providerManager.embedded.GetUntracked() {
			t.Error("renaming the inline provider opened a modal editor")
		}
	})
	screen.Press("id:provider-expand-renamed")
	screen.Press("id:provider-clone-renamed")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitUntil(5*time.Second, func() bool {
		return a.providerID.GetUntracked() == "renamed-copy" && !a.providerManager.loading.GetUntracked()
	})
	onNativeUI(t, screen, a, func() {
		if !a.providerManager.embedded.GetUntracked() {
			t.Error("cloning the inline provider opened a modal editor")
		}
	})
}

func TestProviderWorkspaceCloneFromEmptyWorkspaceStaysInline(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() { a.openSettingsPane(); a.openSettingsSection("models") })
	screen.WaitFor("id:provider-expand-fixture", 5*time.Second)
	screen.Press("id:provider-expand-fixture")
	screen.Press("id:provider-clone-fixture")
	screen.WaitFor("id:confirm-ok", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitFor("id:provider-base", 5*time.Second)
	onNativeUI(t, screen, a, func() {
		if !a.providerManager.embedded.GetUntracked() || a.providerID.GetUntracked() != "fixture-copy" {
			t.Error("cloning from the sidebar bypassed the inline workspace")
		}
	})
}

func TestProviderWorkspaceRenameConfirmsBeforeDiscardingUsageDraft(t *testing.T) {
	a, screen := startNativeSettingsApp(t)
	onNativeUI(t, screen, a, func() {
		a.openSettingsPane()
		a.openSettingsSection("models")
		a.openProviderWorkspace("fixture", "usage")
	})
	screen.WaitFor("id:provider-usage-enabled", 5*time.Second)
	screen.Press("id:provider-usage-enabled")
	screen.Press("id:provider-tab-connection")
	screen.Press("id:provider-advanced")
	screen.Type("id:provider-rename-id", "-renamed")
	screen.Press("id:provider-rename-save")
	screen.WaitFor("text:放弃未保存的更改？", 5*time.Second)
	screen.Press("id:confirm-cancel")
	if !providerConfigured("fixture") || providerConfigured("fixture-renamed") {
		t.Fatal("canceling the discard prompt still renamed the provider")
	}
	screen.Press("id:provider-rename-save")
	screen.WaitFor("text:放弃未保存的更改？", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitFor("text:重命名供应商？", 5*time.Second)
	screen.Press("id:confirm-ok")
	screen.WaitUntil(5*time.Second, func() bool {
		return a.providerID.GetUntracked() == "fixture-renamed" && !a.providerManager.loading.GetUntracked()
	})
	onNativeUI(t, screen, a, func() {
		if a.confirmOpen.GetUntracked() || !a.providerManager.embedded.GetUntracked() || a.providerManager.usage.dirty.GetUntracked() {
			t.Error("rename prompted after mutation or retained a discarded usage draft")
		}
	})
}

func TestProviderWorkspaceCreateKeepsCallerSurface(t *testing.T) {
	for _, inline := range []bool{false, true} {
		t.Run(map[bool]string{false: "modal", true: "inline"}[inline], func(t *testing.T) {
			a, screen := startNativeSettingsApp(t)
			onNativeUI(t, screen, a, func() {
				a.openSettingsPane()
				a.openSettingsSection("models")
				if inline {
					a.openProviderWorkspace("", "connection")
				} else {
					a.openProviderDialog("")
				}
			})
			screen.WaitFor("id:provider-add-id", 5*time.Second)
			screen.Type("id:provider-add-id", "created")
			screen.Type("id:provider-add-base", "https://example.invalid/v1")
			screen.Press("id:provider-add-save")
			screen.WaitFor("id:provider-model-add-manual-created", 5*time.Second)
			onNativeUI(t, screen, a, func() {
				if a.providerManager.embedded.GetUntracked() != inline {
					t.Errorf("created provider changed caller surface: inline=%v", inline)
				}
			})
		})
	}
}

func TestProviderWorkspaceDeleteClosesCurrentEditor(t *testing.T) {
	for _, bulk := range []bool{false, true} {
		name := "single"
		if bulk {
			name = "selected"
		}
		t.Run(name, func(t *testing.T) {
			a, screen := startNativeSettingsApp(t)
			onNativeUI(t, screen, a, func() {
				a.openSettingsPane()
				a.openSettingsSection("models")
				a.openProviderWorkspace("fixture", "connection")
			})
			screen.WaitFor("id:provider-key", 5*time.Second)
			screen.WaitFor("id:provider-expand-fixture", 5*time.Second)
			screen.Type("id:provider-key", "deleted-draft")
			if bulk {
				screen.Press("id:provider-select-fixture")
				screen.Press("id:provider-delete-selected")
			} else {
				screen.Press("id:provider-expand-fixture")
				screen.Press("id:provider-delete-fixture")
			}
			screen.WaitFor("id:confirm-ok", 5*time.Second)
			screen.Press("id:confirm-ok")
			screen.WaitForGone("id:provider-card-fixture", 5*time.Second)
			onNativeUI(t, screen, a, func() {
				if a.providerOpen.GetUntracked() || a.providerKeySig.GetUntracked() != "" {
					t.Error("deleted provider left an editable stale form")
				}
			})
			if providerConfigured("fixture") {
				t.Error("deleted provider remains configured")
			}
		})
	}
}
