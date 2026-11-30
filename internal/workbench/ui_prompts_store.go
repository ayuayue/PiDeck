//go:build !js && !android && !ios

package workbench

import (
	"context"
	"fmt"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) openPromptStore() {
	v := a.resourceBrowser()
	a.promptStoreOpen.Set(true)
	if a.promptStoreURL.GetUntracked() == "" {
		a.promptStoreURL.Set(a.cfg.PromptIndexURL)
	}
	if len(v.promptItems.GetUntracked()) == 0 && !a.promptStoreBusy.GetUntracked() {
		a.loadPromptCatalog(v.prompts.source.GetUntracked())
	}
}

func (a *app) loadPromptIndex() {
	rawURL := strings.TrimSpace(a.promptStoreURL.GetUntracked())
	if rawURL == "" {
		a.promptStoreErr.Set(apptext.T("先填一个索引链接"))
		return
	}
	v := &a.resourceBrowser().prompts
	v.stop()
	v.source.Set("custom")
	gen := v.gen
	lifetime := a.lifetime
	if lifetime == nil {
		lifetime = context.Background()
	}
	ctx, cancel := context.WithTimeout(lifetime, 30*time.Second)
	v.cancel = cancel
	a.promptStoreBusy.Set(true)
	a.promptStoreErr.Set("")
	go func() {
		defer cancel()
		list, err := fetchPromptIndexContext(ctx, rawURL)
		a.cx.Post(func() {
			if gen != v.gen || !a.promptStoreOpen.GetUntracked() {
				return
			}
			a.promptStoreBusy.Set(false)
			if err != nil {
				a.promptStoreErr.Set(err.Error())
				return
			}
			a.promptStoreList.Set(list)
			a.cfg.PromptIndexURL = rawURL
			if a.st != nil {
				a.st.edit(func(c *config) { c.PromptIndexURL = rawURL })
			}
		})
	}()
}

func (a *app) installPromptPack(e promptIndexEntry) {
	if a.promptStoreInstalling.GetUntracked() != "" {
		return
	}
	a.promptStoreInstalling.Set(e.ID)
	go func() {
		added, skipped, err := a.installPromptIndexEntry(e)
		list := a.loadPrompts()
		a.cx.Post(func() {
			a.promptStoreInstalling.Set("")
			if err != nil {
				a.toast(ui.ToastError, "导入失败", err.Error())
				return
			}
			if a.promptStoreDone == nil {
				a.promptStoreDone = map[string]bool{}
			}
			a.promptStoreDone[e.ID] = true
			a.prompts.Set(list)
			if added == 0 {
				a.toast(ui.ToastInfo, "没有新的提示词", fmt.Sprintf("已跳过 %d 条重复。", skipped))
				return
			}
			a.toast(ui.ToastSuccess, fmt.Sprintf("已导入 %d 条", added), fmt.Sprintf("跳过 %d 条重复。", skipped))
		})
	}()
}

func (a *app) importOfficialPrompts() {
	if a.promptStoreBusy.GetUntracked() || a.promptStoreInstalling.GetUntracked() != "" {
		return
	}
	a.promptStoreInstalling.Set("official")
	go func() {
		pack, err := officialPromptPack()
		added, skipped := 0, 0
		if err == nil {
			added, skipped, err = a.importPromptPack(pack)
		}
		list := a.loadPrompts()
		a.cx.Post(func() {
			a.promptStoreInstalling.Set("")
			if err != nil {
				a.toast(ui.ToastError, "导入失败", err.Error())
				return
			}
			a.prompts.Set(list)
			if added == 0 {
				a.toast(ui.ToastInfo, "没有新的提示词", fmt.Sprintf("已跳过 %d 条重复。", skipped))
				return
			}
			a.toast(ui.ToastSuccess, fmt.Sprintf("已导入 %d 条", added), fmt.Sprintf("跳过 %d 条重复。", skipped))
		})
	}()
}

func (a *app) installOfficialPromptTemplates() {
	if a.promptStoreBusy.GetUntracked() || a.promptStoreInstalling.GetUntracked() != "" {
		return
	}
	a.promptStoreInstalling.Set("official-pi")
	go func() {
		added, skipped := 0, 0
		pack, err := officialPromptPack()
		if err == nil {
			added, skipped, err = installOfficialPromptsToPi(pack)
		}
		templates := readPiPromptTemplates()
		a.cx.Post(func() {
			a.promptStoreInstalling.Set("")
			if err != nil {
				a.toast(ui.ToastError, "安装提示词失败", err.Error())
				return
			}
			if a.resources != nil {
				r := a.resources.GetUntracked()
				r.Templates = templates
				a.resources.Set(r)
			}
			if added == 0 {
				a.toast(ui.ToastInfo, "已安装到 pi 提示词", fmt.Sprintf("跳过 %d 个已有文件。", skipped))
				return
			}
			a.toast(ui.ToastSuccess, "已安装到 pi 提示词", fmt.Sprintf("新增 %d 个，跳过 %d 个已有文件。", added, skipped))
		})
	}()
}
