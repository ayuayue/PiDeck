//go:build !js && !android && !ios

package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/remotewire"
)

const codexNativeID = "codex-native"

const (
	codexSandboxOption        = "sandbox"
	codexApprovalPolicyOption = "approval_policy"
	codexDefaultOptionValue   = "default"
)

var codexSandboxChoices = []acpConfigChoice{
	{Value: codexDefaultOptionValue, Name: "跟随 Codex 配置"},
	{Value: "read-only", Name: "只读"},
	{Value: "workspace-write", Name: "工作区可写"},
	{Value: "danger-full-access", Name: "完全访问"},
}

var codexApprovalPolicyChoices = []acpConfigChoice{
	{Value: codexDefaultOptionValue, Name: "跟随 Codex 配置"},
	{Value: "on-request", Name: "操作时询问"},
	{Value: "on-failure", Name: "操作失败时询问"},
	{Value: "never", Name: "不询问"},
}

func hasSessionHistory(s *session) bool {
	for _, t := range s.turns.GetUntracked() {
		if s.pendingPrompt == nil || t.ID != s.pendingPrompt.turnID {
			return true
		}
	}
	return false
}

// The existing external-session archive stores the preset ID, so native
// and ACP Codex have distinct identities without a new archive format.
func nativeCodexPreset() acpPreset {
	return acpPreset{ID: codexNativeID, Name: "Codex", Command: "codex", Args: []string{"app-server"}}
}

type codexLaunchSettings struct {
	model, effort, sandbox, approvalPolicy string
	readOnly                               bool
}

type codexSession struct {
	mu       sync.Mutex
	thread   string
	model    string
	effort   string
	models   []codexModel
	active   *codexActiveTurn
	settings codexLaunchSettings
}

type codexActiveTurn struct {
	id        string
	cancel    bool
	finished  chan codexTurn
	textItems map[string]bool
}

type codexModel struct {
	Model   string `json:"model"`
	Name    string `json:"displayName"`
	Default string `json:"defaultReasoningEffort"`
	Efforts []struct {
		ID          string `json:"reasoningEffort"`
		Description string `json:"description"`
	} `json:"supportedReasoningEfforts"`
}

type codexTurn struct {
	ID     string      `json:"id"`
	Status string      `json:"status"`
	Items  []codexItem `json:"items"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (c *acpClient) initializeCodex(ctx context.Context) error {
	params := map[string]any{"clientInfo": map[string]string{"name": "pideck", "title": "PiDeck", "version": "1.0.0"}}
	if err := c.callContext(ctx, "initialize", params, nil, 30*time.Second); err != nil {
		return err
	}
	if err := c.notify("initialized", nil); err != nil {
		return err
	}
	c.loadSupported, c.imageSupported = true, true
	return nil
}

func (c *acpClient) openCodex(savedID, cwd string) (acpModeState, error) {
	var out struct {
		Thread struct {
			ID    string      `json:"id"`
			Turns []codexTurn `json:"turns"`
		} `json:"thread"`
		Model    string `json:"model"`
		Effort   string `json:"reasoningEffort"`
		Provider string `json:"modelProvider"`
	}
	x := c.codex
	method := "thread/start"
	params := map[string]any{"cwd": cwd}
	if savedID != "" {
		method, params["threadId"] = "thread/resume", savedID
		params["excludeTurns"] = true
	}
	if x.settings.model != "" {
		params["model"] = x.settings.model
	}
	if x.settings.effort != "" {
		params["config"] = map[string]string{"model_reasoning_effort": x.settings.effort}
	}
	x.addPermissionSettings(params)
	if err := c.call(method, params, &out, 60*time.Second); err != nil {
		return acpModeState{}, err
	}
	if out.Thread.ID == "" || (savedID != "" && savedID != out.Thread.ID) {
		return acpModeState{}, errors.New("Codex returned an unexpected thread ID")
	}
	models := c.codexModels(out.Provider)
	x.mu.Lock()
	x.thread, x.model, x.effort, x.models = out.Thread.ID, out.Model, out.Effort, models
	state := acpModeState{Options: x.options()}
	x.mu.Unlock()
	if savedID != "" && len(out.Thread.Turns) == 0 {
		var page struct {
			Data []codexTurn `json:"data"`
		}
		if err := c.call("thread/turns/list", map[string]any{"threadId": savedID, "limit": 16, "itemsView": "full"}, &page, 5*time.Second); err == nil {
			out.Thread.Turns = page.Data
			slices.Reverse(out.Thread.Turns)
		}
	}
	for _, turn := range out.Thread.Turns {
		for _, item := range turn.Items {
			c.codexHistoryItem(out.Thread.ID, item)
		}
	}
	return state, nil
}

func (c *acpClient) codexModels(provider string) []codexModel {
	var result []codexModel
	params := map[string]any{"limit": 100}
	if provider != "" {
		params["modelProvider"] = provider
	}
	seen := map[string]bool{}
	for range 5 {
		var page struct {
			Data []codexModel `json:"data"`
			Next string       `json:"nextCursor"`
		}
		if err := c.call("model/list", params, &page, 3*time.Second); err != nil {
			break
		}
		result = append(result, page.Data...)
		if page.Next == "" || seen[page.Next] {
			break
		}
		seen[page.Next] = true
		params["cursor"] = page.Next
	}
	return result
}

func (x *codexSession) options() []acpConfigOption {
	var out []acpConfigOption
	if x.model != "" {
		models := []acpConfigChoice{{Value: x.model, Name: x.model}}
		var efforts []acpConfigChoice
		for _, model := range x.models {
			if model.Model == "" {
				continue
			}
			entry := acpConfigChoice{Value: model.Model, Name: firstNonEmpty(model.Name, model.Model)}
			if model.Model != x.model {
				models = append(models, entry)
				continue
			}
			models[0] = entry
			for _, effort := range model.Efforts {
				efforts = append(efforts, acpConfigChoice{Value: effort.ID, Name: effort.ID, Description: effort.Description})
			}
		}
		modelChoices, _ := json.Marshal(models)
		out = append(out, acpConfigOption{ID: "model", Name: "Model", Category: "model", Type: "select", CurrentValue: acpTextValue(x.model), Values: modelChoices})
		if len(efforts) > 0 || x.effort != "" {
			if len(efforts) == 0 {
				efforts = append(efforts, acpConfigChoice{Value: x.effort, Name: x.effort})
			}
			choices, _ := json.Marshal(efforts)
			out = append(out, acpConfigOption{ID: "effort", Name: "Reasoning effort", Category: "thought_level", Type: "select", CurrentValue: acpTextValue(x.effort), Values: choices})
		}
	}
	sandboxChoices, _ := json.Marshal(codexLocalizedChoices(codexSandboxChoices))
	approvalChoices, _ := json.Marshal(codexLocalizedChoices(codexApprovalPolicyChoices))
	out = append(out,
		acpConfigOption{ID: codexSandboxOption, Name: apptext.T("沙箱权限"), Category: "permissions", Type: "select",
			CurrentValue: acpTextValue(x.sandboxValue()), Values: sandboxChoices},
		acpConfigOption{ID: codexApprovalPolicyOption, Name: apptext.T("审批策略"), Category: "permissions", Type: "select",
			CurrentValue: acpTextValue(x.approvalPolicyValue()), Values: approvalChoices},
	)
	return out
}

func codexLocalizedChoices(choices []acpConfigChoice) []acpConfigChoice {
	out := slices.Clone(choices)
	for i := range out {
		out[i].Name = apptext.T(out[i].Name)
	}
	return out
}

func (x *codexSession) setOption(sid, id, value string) ([]acpConfigOption, error) {
	x.mu.Lock()
	defer x.mu.Unlock()
	if sid != x.thread || x.active != nil {
		return nil, errors.New("Codex thread is unavailable or running")
	}
	for _, option := range x.options() {
		if option.ID != id {
			continue
		}
		for _, choice := range option.Choices() {
			if choice.Value != value {
				continue
			}
			switch id {
			case "model":
				if x.model != value {
					x.model, x.effort = value, ""
					for _, model := range x.models {
						if model.Model == value {
							x.effort = model.Default
							break
						}
					}
				}
			case "effort":
				x.effort = value
			case codexSandboxOption:
				x.settings.sandbox = codexPermissionSetting(value)
			case codexApprovalPolicyOption:
				x.settings.approvalPolicy = codexPermissionSetting(value)
			}
			return x.options(), nil
		}
	}
	return nil, fmt.Errorf("unsupported Codex option %s=%s", id, value)
}

func (x *codexSession) sandboxValue() string {
	if x.settings.sandbox != "" {
		return x.settings.sandbox
	}
	if x.settings.readOnly {
		return "read-only"
	}
	return codexDefaultOptionValue
}

func (x *codexSession) approvalPolicyValue() string {
	if x.settings.approvalPolicy != "" {
		return x.settings.approvalPolicy
	}
	if x.settings.readOnly {
		return "never"
	}
	return codexDefaultOptionValue
}

func (x *codexSession) addPermissionSettings(params map[string]any) {
	sandbox, approval := x.settings.sandbox, x.settings.approvalPolicy
	if x.settings.readOnly {
		if sandbox == "" {
			sandbox = "read-only"
		}
		if approval == "" {
			approval = "never"
		}
	}
	if sandbox != "" {
		params["sandbox"] = sandbox
	}
	if approval != "" {
		params["approvalPolicy"] = approval
	}
}

func codexPermissionSetting(value string) string {
	if value == codexDefaultOptionValue {
		return ""
	}
	return value
}

func codexLaunchSettingsWithPreferences(settings codexLaunchSettings, values map[string]string) codexLaunchSettings {
	if settings.readOnly {
		return settings
	}
	if settings.sandbox == "" && slices.ContainsFunc(codexSandboxChoices[1:], func(choice acpConfigChoice) bool {
		return choice.Value == values[codexSandboxOption]
	}) {
		settings.sandbox = values[codexSandboxOption]
	}
	if settings.approvalPolicy == "" && slices.ContainsFunc(codexApprovalPolicyChoices[1:], func(choice acpConfigChoice) bool {
		return choice.Value == values[codexApprovalPolicyOption]
	}) {
		settings.approvalPolicy = values[codexApprovalPolicyOption]
	}
	return settings
}

func (c *acpClient) codexThreadID() string {
	c.codex.mu.Lock()
	defer c.codex.mu.Unlock()
	return c.codex.thread
}

func (c *acpClient) promptCodex(sid, text string, images []remotewire.Image) (string, error) {
	input := []map[string]any{{"type": "text", "text": text, "text_elements": []any{}}}
	for _, image := range encodeImages(images) {
		if data, ok := image["data"].(string); ok {
			input = append(input, map[string]any{"type": "image", "url": fmt.Sprintf("data:%s;base64,%s", image["mimeType"], data)})
		}
	}
	x := c.codex
	x.mu.Lock()
	if sid != x.thread || x.active != nil {
		x.mu.Unlock()
		return "", errors.New("Codex thread is unavailable or running")
	}
	active := &codexActiveTurn{finished: make(chan codexTurn, 1), textItems: map[string]bool{}}
	x.active = active
	params := map[string]any{"threadId": sid, "input": input}
	if x.model != "" {
		params["model"] = x.model
	}
	if x.effort != "" {
		params["effort"] = x.effort
	}
	x.mu.Unlock()
	defer func() {
		x.mu.Lock()
		x.active = nil
		x.mu.Unlock()
	}()
	var out struct {
		Turn codexTurn `json:"turn"`
	}
	if err := c.call("turn/start", params, &out, 45*time.Second); err != nil {
		// A lost start response may leave a live turn with no usable ID.
		// Retire this connection instead of accepting a second prompt.
		go c.stop()
		return "", err
	}
	if out.Turn.ID == "" {
		go c.stop()
		return "", errors.New("Codex returned no turn ID")
	}
	x.mu.Lock()
	active.id = out.Turn.ID
	cancel := active.cancel
	x.mu.Unlock()
	if cancel {
		c.interruptCodex(sid, out.Turn.ID)
	}
	timer := time.NewTimer(6 * time.Hour)
	defer timer.Stop()
	for {
		select {
		case turn := <-active.finished:
			if turn.ID != out.Turn.ID {
				continue
			}
			switch turn.Status {
			case "completed":
				return "end_turn", nil
			case "interrupted":
				return "cancelled", nil
			default:
				if turn.Error != nil && turn.Error.Message != "" {
					return "", errors.New(turn.Error.Message)
				}
				return "", fmt.Errorf("Codex turn ended with status %q", turn.Status)
			}
		case <-c.done:
			return "", errors.New("Codex App Server disconnected during the turn")
		case <-timer.C:
			c.interruptCodex(sid, out.Turn.ID)
			return "", errors.New("Codex turn timed out")
		}
	}
}

func (c *acpClient) cancelCodex(sid string) {
	x := c.codex
	x.mu.Lock()
	if x.thread != sid || x.active == nil || x.active.cancel {
		x.mu.Unlock()
		return
	}
	x.active.cancel = true
	id := x.active.id
	x.mu.Unlock()
	if id != "" {
		c.interruptCodex(sid, id)
	}
}

func (c *acpClient) interruptCodex(sid, id string) {
	go func() {
		_ = c.call("turn/interrupt", map[string]string{"threadId": sid, "turnId": id}, nil, 15*time.Second)
	}()
}
