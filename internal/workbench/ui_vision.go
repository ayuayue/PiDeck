//go:build !js && !android && !ios

package workbench

// The vision bridge's dialog: an image, a question, and a vision model
// that turns the picture into text a text-only model can read.

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// visionInput records the inputs that own a request and its result.
type visionInput struct {
	provider, path, model, question string
}

func (a *app) visionInputs() visionInput {
	return visionInput{a.visionProvider.Get(), a.visionPath.Get(), a.visionModel.Get(), a.visionQuestion.Get()}
}

// visionResultText also guards action handlers, including direct insertion and
// native picker writes that bypass the dialog's input handlers.
func (a *app) visionResultText() string {
	if !a.visionOpen.Get() || a.visionBusy.Get() || a.visionInputs() != a.visionSource {
		return ""
	}
	return a.visionText.Get()
}

// openVisionDialog shows the bridge with the last choices.
func (a *app) openVisionDialog() {
	a.visionGeneration++
	providers := readProviderConfigs()
	id := a.cfg.VisionProvider
	known := false
	for _, cfg := range providers {
		if cfg.ID == id {
			known = true
		}
	}
	if !known && len(providers) > 0 {
		id = providers[0].ID
	}
	a.visionProvider.Set(id)
	a.visionModel.Set(a.cfg.VisionModel)
	a.visionPath.Set("")
	a.visionQuestion.Set(defaultVisionQuestion)
	a.visionErr.Set("")
	a.visionText.Set("")
	a.visionBusy.Set(false)
	a.visionOpen.Set(true)
}

// visionProviderConfig finds the chosen provider.
func visionProviderConfig(id string) *providerConfig {
	for _, cfg := range readProviderConfigs() {
		if cfg.ID == id {
			cp := cfg
			return &cp
		}
	}
	return nil
}

// runVision reads the picture and asks the vision model about it.
func (a *app) runVision() {
	if a.visionBusy.GetUntracked() {
		return
	}
	if !a.visionOpen.GetUntracked() {
		return
	}
	input, generation := a.visionInputs(), a.visionGeneration
	path := strings.TrimSpace(input.path)
	if path == "" {
		a.visionErr.Set("先选一张图片。")
		return
	}
	model := strings.TrimSpace(input.model)
	question := strings.TrimSpace(input.question)
	a.visionSource = input
	a.visionBusy.Set(true)
	a.visionErr.Set("")
	a.visionText.Set("")
	go func() {
		cfg := visionProviderConfig(input.provider)
		text, err := func() (string, error) {
			if cfg == nil {
				return "", errors.New("先选一个供应商；在设置 → 模型与认证里配置。")
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				return "", fmt.Errorf("读不了这张图片：%w", err)
			}
			if len(raw) > 20<<20 {
				return "", errors.New("图片太大，换一张 20 MB 以内的。")
			}
			return describeImage(*cfg, model, question, raw, imageMimeOf(raw))
		}()
		a.cx.Post(func() {
			if generation != a.visionGeneration || !a.visionOpen.GetUntracked() {
				return
			}
			a.visionBusy.Set(false)
			if input != a.visionInputs() {
				return
			}
			if err != nil {
				a.visionErr.Set(err.Error())
				return
			}
			a.visionText.Set(text)
			a.cfg.VisionProvider, a.cfg.VisionModel = cfg.ID, model
			if a.st != nil {
				a.st.change(func(c *config) { c.VisionProvider, c.VisionModel = cfg.ID, model })
				a.saveConfigAsync()
			}
		})
	}()
}

// insertVisionText puts the description in the composer, after what is
// already drafted.
func (a *app) insertVisionText() {
	s := a.active()
	text := strings.TrimSpace(a.visionResultText())
	if text == "" {
		return
	}
	if s == nil {
		a.toast(ui.ToastInfo, "先开一个会话", "描述会插到输入框里。")
		return
	}
	draft := strings.TrimSpace(s.draft.GetUntracked())
	if draft != "" {
		draft += "\n\n"
	}
	s.draft.Set(draft + text)
	a.visionOpen.Set(false)
	a.toast(ui.ToastSuccess, "已插入输入框", "可以随下一条消息发出去。")
}

// visionDialog turns an image into a description.
func (a *app) visionDialog() core.Node {
	return core.Func(func(cx *core.Scope) core.Node {
		colors := ui.ColorsOf(cx)
		pathInput := core.NewHolder(cx, func(*core.Scope) core.Node {
			return core.Input{Value: a.visionPath.Get, OnChange: a.visionPath.Set, Placeholder: apptext.T("图片路径，或从项目里选"),
				Label: apptext.T("图片路径"), TestID: "vision-path",
				Style: core.Style{Height: core.Pt(32), Padding: core.Symmetric(0, 9), FontSize: 11.5, FontFamily: viewkit.MonoFont(), BorderWidth: 1, CornerRadius: 7},
				StyleFunc: func() core.Style {
					return core.Style{Color: colors.Text(), Background: colors.Field(), BorderColor: colors.FieldBorder()}
				}}
		})
		questionInput := core.NewHolder(cx, func(*core.Scope) core.Node {
			return core.Input{Value: a.visionQuestion.Get, OnChange: a.visionQuestion.Set, Multiline: true, AutoFocus: true,
				Placeholder: defaultVisionQuestion, Label: apptext.T("问题"), TestID: "vision-question",
				Style: core.Style{MinHeight: core.Pt(58), MaxHeight: core.Pt(120), Padding: core.Symmetric(8, 10), FontSize: 12.5},
				StyleFunc: func() core.Style {
					return core.Style{Color: colors.Text(), Background: colors.Field(), BorderWidth: 1, BorderColor: colors.FieldBorder(), CornerRadius: 8,
						PlaceholderColor: colors.Faint(), CaretColor: colors.Text(), SelectionColor: colors.Now().Selection}
				}}
		})
		modelInput := core.NewHolder(cx, func(*core.Scope) core.Node {
			return core.Input{Value: a.visionModel.Get, OnChange: a.visionModel.Set, Placeholder: apptext.T("支持图片输入的模型名，如 gpt-4o-mini"),
				Label: apptext.T("视觉模型"), TestID: "vision-model",
				Style: core.Style{Height: core.Pt(32), Padding: core.Symmetric(0, 9), FontSize: 12, FontFamily: viewkit.MonoFont(), BorderWidth: 1, CornerRadius: 7},
				StyleFunc: func() core.Style {
					return core.Style{Color: colors.Text(), Background: colors.Field(), BorderColor: colors.FieldBorder()}
				}}
		})
		// Result availability can rebuild the surrounding content; holders keep
		// the native input nodes alive through that first edit and later replies.
		result := core.NewMemo(cx, a.visionResultText)
		return core.Dynamic(func(cx *core.Scope) core.Node {
			colors := ui.ColorsOf(cx)
			providers := readProviderConfigs()
			var providerChoices []choice[string]
			for _, cfg := range providers {
				providerChoices = append(providerChoices, choice[string]{Value: cfg.ID, Label: cfg.ID})
			}
			busy := a.visionBusy.Get()
			text := result.Get()
			var body []core.Node
			if len(providerChoices) > 0 {
				body = append(body, core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
					ui.Text(apptext.T("供应商"), 10.5, ui.Medium, colors.Muted),
					choiceChips(providerChoices, func() string { return a.visionProvider.Get() }, func(v string) { a.visionProvider.Set(v) }),
				}})
			} else {
				body = append(body, core.Text{Content: apptext.T("还没有供应商。先在 设置 → 模型与认证 里配置一个支持图片输入的供应商。"),
					Style: core.Style{FontSize: 11, LineHeight: 16}, StyleFunc: ui.Colored(colors.Warn)})
			}
			body = append(body,
				core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
					ui.Text(apptext.T("图片"), 10.5, ui.Medium, colors.Muted),
					core.View{Style: core.Style{Direction: core.Row, Gap: 6}, Children: []core.Node{
						core.View{Style: core.Style{FlexGrow: 1, MinWidth: core.Pt(0)}, Children: []core.Node{
							pathInput.Place(),
						}},
						ui.Button{Text: apptext.T("选择…"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "vision-pick",
							OnPress: func() { a.pickNative("image") }},
					}},
				}},
				core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
					ui.Text(apptext.T("问题"), 10.5, ui.Medium, colors.Muted),
					questionInput.Place(),
				}},
				core.View{Style: core.Style{Gap: 4}, Children: []core.Node{
					ui.Text(apptext.T("视觉模型"), 10.5, ui.Medium, colors.Muted),
					modelInput.Place(),
				}},
			)
			switch {
			case busy:
				body = append(body, core.View{Style: core.Style{Direction: core.Row, AlignItems: core.AlignCenter, Gap: 8, Padding: core.Symmetric(6, 0)}, Children: []core.Node{
					ui.Spinner{Size: 14}, ui.Text(apptext.T("正在读图…"), 11.5, ui.Regular, colors.Muted)}})
			case a.visionErr.Get() != "":
				body = append(body, core.Text{Content: a.visionErr.Get(), MaxLines: 4, Style: core.Style{FontSize: 11, LineHeight: 16},
					StyleFunc: ui.Colored(colors.Danger)})
			case text != "":
				body = append(body, core.View{TestID: "vision-result", Style: core.Style{Gap: 4}, Children: []core.Node{
					ui.Text(apptext.T("描述"), 10.5, ui.Medium, colors.Muted),
					a.scrollStashFor("visionDialog:1").Bind(cx, core.Scroll{Style: core.Style{MaxHeight: core.Pt(220)}, Children: []core.Node{
						core.Text{Content: text, Selectable: core.SelectableOn,
							Style: core.Style{FontSize: 12, LineHeight: 18, Color: colors.Text(), Padding: core.Edges{Right: viewkit.PanelInset}}},
					}}),
				}})
			}
			footer := []core.Node{
				ui.Button{Text: apptext.T("取消"), Variant: ui.ButtonGhost, Size: ui.SizeSmall, OnPress: func() { a.visionOpen.Set(false) }},
			}
			if text != "" {
				footer = append(footer,
					ui.Button{Text: apptext.T("复制"), Variant: ui.ButtonSecondary, Size: ui.SizeSmall, TestID: "vision-copy",
						OnPress: func() {
							if text := a.visionResultText(); text != "" {
								a.copyText(text, "描述")
							}
						}},
					ui.Button{Text: apptext.T("插入输入框"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "vision-insert", OnPress: a.insertVisionText})
			}
			footer = append(footer, ui.Button{Text: apptext.T("描述"), Variant: ui.ButtonPrimary, Size: ui.SizeSmall, TestID: "vision-run",
				Disabled: func() bool { return a.visionBusy.Get() || len(providerChoices) == 0 }, OnPress: a.runVision})
			return ui.Dialog{
				Open:         a.visionOpen.Get,
				OnOpenChange: func(open bool, _ base.Reason) { a.visionOpen.Set(open) },
				Title:        apptext.T("描述图片"),
				TestID:       "vision-dialog",
				Style:        core.Style{Width: a.dialogWidth(viewkit.DialogEditorWidth)},
				Children: []core.Node{a.scrollStashFor("visionDialog:2").Bind(cx, core.Scroll{Style: core.Style{MinHeight: core.Pt(0), FlexShrink: 1},
					StyleFunc: func() core.Style { return core.Style{MaxHeight: dialogBodyHeight(cx, viewkit.DialogManagerBodyHeight)} },
					Children: []core.Node{
						core.View{Style: core.Style{Gap: 12, Padding: core.Edges{Right: viewkit.PanelInset}}, Children: body}}})},
				Footer: footer,
			}
		})
	})
}
