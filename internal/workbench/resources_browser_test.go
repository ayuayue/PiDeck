//go:build !js && !android && !ios

package workbench

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/nsgotest"
)

func TestResourceTabsSeparateKindsAndFilter(t *testing.T) {
	screen, a := settingsToolsFixture(t, "resources", false)
	screen.Post(func() {
		r := a.resources.GetUntracked()
		r.Skills = []skillInfo{{Name: "design-review", Description: strings.Repeat("A useful design skill. ", 30), Dir: "C:/skills/design-review"}}
		a.resources.Set(r)
	})
	screen.WaitFor("id:resource-tab-skills", 5*time.Second)
	screen.WaitFor("id:skill-row", 5*time.Second)
	if nsgotest.Target() != "" {
		screen.Screenshot("settings-resources-skills")
	}
	if screen.Exists("id:extension-status-npm-active") {
		t.Fatal("extensions share the skills tab")
	}
	screen.Type("id:resource-search", "missing")
	screen.WaitFor("text:"+apptext.T("没有匹配的资源"), 5*time.Second)
	screen.Clear("id:resource-search")
	screen.WaitFor("id:skill-row", 5*time.Second)
	screen.Press("id:resource-tab-extensions")
	screen.WaitFor("id:extension-status-npm-active", 5*time.Second)
	screen.WaitFor("id:resource-update-npm-active", 5*time.Second)
	screen.WaitFor("id:resource-remove-npm-active", 5*time.Second)
	screen.WaitFor("id:resource-home-npm-active", 5*time.Second)
	if nsgotest.Target() != "" {
		screen.Screenshot("settings-resources-extensions")
	}
	if screen.Exists("id:skill-row") {
		t.Fatal("skills remain visible after choosing extensions")
	}
	screen.Press("id:resource-tab-prompts")
	screen.WaitFor("id:resource-prompt-new", 5*time.Second)
	screen.WaitFor("id:prompt-store-open", 5*time.Second)
	if nsgotest.Target() != "" {
		screen.Screenshot("settings-resources-prompts")
	}
	if screen.Exists("id:extension-status-npm-active") {
		t.Fatal("extensions remain visible after choosing prompts")
	}
}

func TestResourceActionsFitNarrowScrollableColumn(t *testing.T) {
	before := apptext.CurrentLanguage()
	apptext.SetLanguage(apptext.LangRuRU)
	t.Cleanup(func() { apptext.SetLanguage(before) })
	for _, dark := range []bool{false, true} {
		t.Run(map[bool]string{false: "light", true: "dark"}[dark], func(t *testing.T) {
			screen, a := settingsToolsFixture(t, "resources", dark)
			screen.Post(func() {
				r := a.resources.GetUntracked()
				r.Extensions[0].Description = strings.Repeat("Long extension description ", 70)
				for i := 0; i < 25; i++ {
					r.Extensions = append(r.Extensions, extensionInfo{Source: "npm:other-" + strconv.Itoa(i), Bare: "other-" + strconv.Itoa(i), Enabled: true})
				}
				a.resources.Set(r)
			})
			screen.Press("id:resource-tab-extensions")
			screen.Press("id:resource-extension-npm-active-select")
			screen.WaitFor("id:resource-extension-npm-active-detail", 5*time.Second)
			page := screen.Find("id:settings-page")
			if page.Content.Height <= page.Bounds().Size.Height {
				t.Fatal("fixture does not overflow vertically")
			}
			if page.Content.Width > page.Bounds().Size.Width+1 {
				t.Fatalf("resource content overflows: content=%v viewport=%v", page.Content, page.Bounds())
			}
			right := page.Bounds().Origin.X + page.Bounds().Size.Width - viewkit.PanelInset
			for _, id := range []string{"resource-home-npm-active", "resource-update-npm-active", "resource-remove-npm-active"} {
				b := screen.Find("id:" + id).Bounds()
				if b.Origin.X+b.Size.Width > right+1 {
					t.Fatalf("%s overlaps the scrollbar inset: action=%v viewport=%v", id, b, page.Bounds())
				}
			}
			if nsgotest.Target() != "" {
				screen.Screenshot("settings-resources-narrow-" + map[bool]string{false: "light", true: "dark"}[dark])
			}
		})
	}
}
