//go:build !js && !android && !ios

package workbench

import (
	"context"
	"crypto/sha256"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/ui"
)

func (a *app) loadPromptCatalog(source string) {
	v := &a.resourceBrowser().prompts
	v.stop()
	gen := v.gen
	v.source.Set(source)
	v.query.Set("")
	v.category.Set("")
	v.selected.Set("")
	v.window.Set(60)
	a.promptStoreErr.Set("")
	if source == "custom" {
		a.promptStoreBusy.Set(false)
		return
	}
	lifetime := a.lifetime
	if lifetime == nil {
		lifetime = context.Background()
	}
	ctx, cancel := context.WithTimeout(lifetime, 3*time.Minute)
	v.cancel = cancel
	a.promptStoreBusy.Set(true)
	a.resourceBrowser().promptItems.Set(nil)
	cache := ""
	if a.st != nil {
		cache = filepath.Join(a.st.dir, "cache", "xueprompts.db")
	}
	go func() {
		defer cancel()
		var pack promptPack
		var err error
		switch source {
		case "official":
			pack, err = officialPromptPack()
		case "community":
			var raw []byte
			raw, err = downloadCatalogData(ctx, communityPromptsURL, 16<<20)
			if err == nil {
				pack, err = parseCommunityPrompts(raw)
			}
		case "chinese":
			pack, err = fetchChinesePrompts(ctx, chinesePromptsBase, cache)
			if err != nil && ctx.Err() == nil && cache != "" {
				if saved, cacheErr := readChinesePrompts(ctx, cache); cacheErr == nil {
					pack, err = saved, nil
				}
			}
		}
		var entries []promptPackEntry
		seen := map[string]bool{}
		for _, item := range pack.Prompts {
			key := strings.ToLower(strings.TrimSpace(item.Title))
			if key == "" || seen[key] {
				continue
			}
			seen[key] = true
			entries = append(entries, item)
		}
		a.ensurePromptLibrary()
		library := a.loadPrompts()
		templates := readPiPromptTemplates()
		a.cx.Post(func() {
			if gen != v.gen || !a.promptStoreOpen.GetUntracked() {
				return
			}
			a.promptStoreBusy.Set(false)
			if err != nil {
				a.promptStoreErr.Set(err.Error())
				return
			}
			a.resourceBrowser().promptItems.Set(entries)
			if a.prompts != nil {
				a.prompts.Set(library)
			}
			if a.resources != nil {
				r := a.resources.GetUntracked()
				r.Templates = templates
				a.resources.Set(r)
			}
		})
	}()
}

func promptCatalogID(p promptPackEntry) string {
	if p.Slug != "" {
		return p.Slug
	}
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(p.Title))))
	return fmt.Sprintf("%x", sum[:8])
}

func (a *app) addCatalogPrompt(entry promptPackEntry, toPi bool) {
	if a.promptStoreInstalling.GetUntracked() != "" {
		return
	}
	id := promptCatalogID(entry)
	a.promptStoreInstalling.Set(id)
	go func() {
		var err error
		if toPi {
			_, _, err = installOfficialPromptsToPi(promptPack{Prompts: []promptPackEntry{entry}})
		} else {
			_, _, err = a.importPromptPack(promptPack{Prompts: []promptPackEntry{entry}})
		}
		list := a.loadPrompts()
		templates := readPiPromptTemplates()
		a.cx.Post(func() {
			a.promptStoreInstalling.Set("")
			if err != nil {
				a.toast(ui.ToastError, apptext.T("保存提示词失败"), err.Error())
				return
			}
			a.prompts.Set(list)
			if a.resources != nil {
				r := a.resources.GetUntracked()
				r.Templates = templates
				a.resources.Set(r)
			}
			title := apptext.T("已添加到提示词库")
			if toPi {
				title = apptext.T("已安装到 pi 提示词")
			}
			a.toast(ui.ToastSuccess, title, entry.Title)
		})
	}()
}

func (a *app) closePromptStore() {
	a.resourceBrowser().prompts.stop()
	a.promptStoreBusy.Set(false)
	a.promptStoreOpen.Set(false)
}
