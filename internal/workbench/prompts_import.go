//go:build !js && !android && !ios

package workbench

import (
	"fmt"
	"strings"

	"github.com/nsgo-dev/nsgo/ui"
)

// openPromptImport asks for a shared pack's URL.
func (a *app) openPromptImport() {
	if a.promptImportBusy.GetUntracked() {
		return
	}
	a.promptImportURL.Set("")
	a.promptImportErr.Set("")
	a.promptImportOpen.Set(true)
}

// importPromptURL prepares both the merged files and their display snapshot.
func (a *app) importPromptURL() {
	if a.promptImportBusy.GetUntracked() {
		return
	}
	url := strings.TrimSpace(a.promptImportURL.GetUntracked())
	if url == "" {
		a.promptImportErr.Set("先填一个链接")
		return
	}
	a.promptImportBusy.Set(true)
	a.promptImportErr.Set("")
	cx, st := a.cx, a.st
	ctx := a.lifetime
	if ctx == nil {
		ctx = cx.Context()
	}
	go func() {
		if ctx.Err() != nil {
			return
		}
		pack, err := fetchPromptPack(url)
		var added, skipped int
		var list []promptItem
		if err == nil {
			library := &app{st: st}
			added, skipped, err = library.importPromptPack(pack)
			if err == nil {
				list = library.loadPrompts()
			}
		}
		if ctx.Err() != nil {
			return
		}
		cx.Post(func() {
			if ctx.Err() != nil || a.st != st {
				return
			}
			a.promptImportBusy.Set(false)
			if err != nil {
				a.promptImportErr.Set(err.Error())
				return
			}
			a.promptImportOpen.Set(false)
			a.prompts.Set(list)
			if added == 0 {
				a.toast(ui.ToastInfo, "没有新的提示词", fmt.Sprintf("已跳过 %d 条重复。", skipped))
				return
			}
			a.toast(ui.ToastSuccess, fmt.Sprintf("已导入 %d 条", added), fmt.Sprintf("跳过 %d 条重复。", skipped))
		})
	}()
}
