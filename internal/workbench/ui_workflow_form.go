//go:build !js && !android && !ios

package workbench

import (
	"context"
	"crypto/rand"
	"strconv"
	"strings"
	"time"

	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/orchestration"
	"example.com/pideck/internal/viewkit"
)

const (
	parallelReview   = "parallel_review"
	sequentialReview = "sequential_review"
	implementReview  = "implement_review"
)

type workflowDraft struct {
	template      *core.Signal[string]
	prompt        *core.Signal[string]
	paths         *core.Signal[string]
	reviewerCount *core.Signal[int]
	implement     *core.Signal[string]
	summary       *core.Signal[string]
	reviewers     [4]*core.Signal[string]
}

func newWorkflowDraft(cx *core.Scope) *workflowDraft {
	draft := &workflowDraft{
		template: core.NewSignal(cx, parallelReview), prompt: core.NewSignal(cx, ""), paths: core.NewSignal(cx, ""),
		reviewerCount: core.NewSignal(cx, 2), implement: core.NewSignal(cx, ""), summary: core.NewSignal(cx, ""),
	}
	for i := range draft.reviewers {
		draft.reviewers[i] = core.NewSignal(cx, "")
	}
	return draft
}

func (a *app) workflowForm(cx *core.Scope, project func() string, draft *workflowDraft) core.Node {
	page := a.workflows
	colors := ui.ColorsOf(cx)
	template, prompt, paths := draft.template, draft.prompt, draft.paths
	reviewerCount, implement, summary, reviewers := draft.reviewerCount, draft.implement, draft.summary, draft.reviewers
	presets := a.acpPresetChoices(cx, func() bool { return project() != "" })
	type projectProfiles struct {
		path   string
		values []orchestration.Profile
	}
	profiles := core.NewResource(cx, func() (string, bool) {
		p := project()
		return p, a.workflowProjectTrusted(p)
	}, func(ctx context.Context, path string, _ core.ResourceInfo) (projectProfiles, error) {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		_, store, err := a.orchestration.open()
		if err != nil {
			return projectProfiles{}, err
		}
		values, err := store.Profiles(ctx, path)
		return projectProfiles{path, values}, err
	})
	options := func() []ui.Option[string] {
		out := []ui.Option[string]{{Value: "", Label: apptext.T("pi · 默认模型")}}
		native := nativeCodexPreset()
		out = append(out, ui.Option[string]{Value: "native:" + native.ID, Label: native.Name})
		for _, preset := range acpPresetOptions(presets) {
			out = append(out, ui.Option[string]{Value: "acp:" + preset.ID, Label: "ACP · " + preset.Name})
		}
		if available, _ := profiles.Get(); available.path == project() {
			for _, profile := range available.values {
				out = append(out, ui.Option[string]{Value: "profile:" + profile.ID, Label: profile.ID, Group: apptext.T("执行预设")})
			}
		}
		return out
	}
	codePaths := func() []string {
		return strings.FieldsFunc(paths.Get(), func(r rune) bool { return r == '\n' || r == '\r' })
	}
	validation := func() string {
		if project() == "" {
			return apptext.T("请选择本机项目。")
		}
		if !a.workflowProjectTrusted(project()) {
			return apptext.T("先在应用里信任这个项目。")
		}
		if len(strings.TrimSpace(prompt.Get())) > 16<<10 {
			return apptext.T("任务提示词最多 16 KiB。")
		}
		if template.Get() == implementReview && orchestration.ValidateCodePaths(codePaths()) != nil {
			return apptext.T("请填写 1–32 个有效的仓库相对路径，每行一个。")
		}
		return ""
	}
	canStart := func() bool {
		if page.busy.Get() || validation() != "" || strings.TrimSpace(prompt.Get()) == "" {
			return false
		}
		choices := options()
		validChoice := func(value string) bool {
			for _, option := range choices {
				if option.Value == value {
					return true
				}
			}
			return false
		}
		if !validChoice(summary.Get()) || (template.Get() == implementReview && !validChoice(implement.Get())) {
			return false
		}
		for _, reviewer := range reviewers[:reviewerCount.Get()] {
			if !validChoice(reviewer.Get()) {
				return false
			}
		}
		return true
	}
	submit := func() {
		if !canStart() {
			return
		}
		request := orchestration.WorkflowRequest{
			RequestID: rand.Text(), Template: template.Get(), Prompt: strings.TrimSpace(prompt.Get()),
			Summary: workflowAgentSpec(summary.Get()),
		}
		for _, reviewer := range reviewers[:reviewerCount.Get()] {
			request.Reviewers = append(request.Reviewers, workflowAgentSpec(reviewer.Get()))
		}
		if request.Template == implementReview {
			agent := workflowAgentSpec(implement.Get())
			request.Implementation, request.CodePaths = &agent, codePaths()
		}
		a.startDesktopWorkflow(project(), request)
	}
	field := func(label string, control core.Node) core.Node {
		return core.View{Style: core.Style{Gap: 4, MinWidth: core.Pt(0)}, Children: []core.Node{
			ui.Text(label, 12, ui.Medium, colors.Text), control,
		}}
	}
	picker := func(id, label string, value *core.Signal[string]) core.Node {
		return field(label, ui.Select[string]{TestID: id, Label: label, Value: value.Get, OnChange: value.Set, Disabled: page.busy.Get,
			Searchable: true, OptionsFunc: options})
	}
	input := func(id, label string, value *core.Signal[string], height core.Points) core.Node {
		return field(label, core.Input{TestID: id, Label: label, Value: value.Get, OnChange: value.Set, Multiline: true, Disabled: page.busy.Get,
			Style: core.Style{Height: core.Pt(height), Padding: core.All(8), CornerRadius: 6, FontSize: 13, BorderWidth: 1},
			StyleFunc: func() core.Style {
				return core.Style{Color: colors.Text(), Background: colors.Field(), BorderColor: colors.FieldBorder()}
			}})
	}
	var slots []core.Node
	for i, reviewer := range reviewers {
		index := i
		slots = append(slots, core.Show{When: func() bool { return reviewerCount.Get() > index }, Then: func(*core.Scope) core.Node {
			number := strconv.Itoa(index + 1)
			return picker("workflow-reviewer-"+number, apptext.T("评审 %s", number), reviewer)
		}})
	}
	return core.View{Style: ui.FillRest, Children: []core.Node{
		core.Scroll{TestID: "workflow-form-scroll", Style: ui.FillRest, Children: []core.Node{
			core.View{Style: core.Style{Padding: core.Edges{Left: viewkit.PanelInset, Right: viewkit.PanelInset, Bottom: viewkit.PanelInset}, Gap: 12}, Children: []core.Node{
				field(apptext.T("工作流模板"), ui.Select[string]{TestID: "workflow-template", Label: apptext.T("工作流模板"), Value: template.Get,
					OnChange: template.Set, Disabled: page.busy.Get, Options: []ui.Option[string]{
						{Value: parallelReview, Label: workflowTemplateLabel(parallelReview)},
						{Value: sequentialReview, Label: workflowTemplateLabel(sequentialReview)},
						{Value: implementReview, Label: workflowTemplateLabel(implementReview)},
					}}),
				input("workflow-prompt", apptext.T("任务提示词"), prompt, 90),
				ui.Text(apptext.T("工作流从干净的 Git 项目启动，每个步骤使用独立工作树。"), 12, ui.Regular, colors.Muted),
				core.Show{When: func() bool { return template.Get() == implementReview }, Then: func(*core.Scope) core.Node {
					return core.View{Style: core.Style{Gap: 12}, Children: []core.Node{
						input("workflow-paths", apptext.T("允许发布的仓库路径（每行一个）"), paths, 62),
						picker("workflow-implement", workflowStepLabel("implement"), implement),
					}}
				}},
				field(apptext.T("评审数量"), ui.Select[int]{TestID: "workflow-reviewer-count", Label: apptext.T("评审数量"),
					Value: reviewerCount.Get, OnChange: reviewerCount.Set, Disabled: page.busy.Get,
					Options: []ui.Option[int]{{Value: 1, Label: "1"}, {Value: 2, Label: "2"}, {Value: 3, Label: "3"}, {Value: 4, Label: "4"}}}),
				core.View{Style: core.Style{Gap: 10}, Children: slots},
				picker("workflow-summary", workflowStepLabel("summary"), summary),
			}},
		}},
		core.View{Style: core.Style{Gap: 6, Padding: core.All(viewkit.PanelInset), FlexShrink: 0}, Children: []core.Node{
			core.Dynamic(func(*core.Scope) core.Node {
				message := firstNonEmpty(page.startErr.Get(), validation())
				if err := profiles.Err(); message == "" && err != nil {
					message = err.Error()
				}
				if message == "" {
					return nil
				}
				return core.View{TestID: "workflow-form-error", Children: []core.Node{workflowDetailText(message, colors.Danger)}}
			}),
			core.View{Style: workflowActionsStyle(), Children: []core.Node{
				ui.Button{TestID: "workflow-start", Icon: lucide.Play, Text: apptext.T("启动工作流"), Disabled: func() bool { return !canStart() }, OnPress: submit},
				ui.Button{TestID: "workflow-close-form", Text: apptext.T("返回"), Variant: ui.ButtonGhost, Disabled: page.busy.Get, OnPress: func() { page.form.Set(nil) }},
			}},
		}},
	}}
}

func workflowAgentSpec(value string) orchestration.AgentSpec {
	kind, id, _ := strings.Cut(value, ":")
	switch kind {
	case "acp", "native":
		return orchestration.AgentSpec{Selection: orchestration.Selection{Backend: kind, Instance: id, UseBackendDefault: true}}
	case "profile":
		return orchestration.AgentSpec{Profile: id}
	default:
		return orchestration.AgentSpec{}
	}
}
