// Package transport adapts the shared mobile client (internal/client) to the
// app.Service interface used by the UI. HTTP, invite parsing, pairing, SSE and
// auth live in internal/client; this package only projects the desktop's JSON
// into UI models and keeps the app's error contract.
package transport

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"pideck/mobile/internal/app"
	"pideck/mobile/internal/client"
)

// Client implements app.Service against one desktop.
type Client struct {
	c    *client.Client
	name string
}

// New builds a service for stored credentials.
func New(c app.Credentials) *Client {
	return &Client{
		c: client.New(client.Credentials{
			BaseURL: c.BaseURL, DeviceID: c.DeviceID, Token: c.Token, HostName: c.HostName,
		}),
		name: c.HostName,
	}
}

// HostName is the desktop name learned at pairing, for the connect screen.
func (c *Client) HostName() string { return c.name }

// Pair exchanges a one-time code for this device's credentials.
func Pair(ctx context.Context, baseURL, code, deviceName string) (app.Credentials, error) {
	creds, err := client.Pair(ctx, baseURL, code, deviceName)
	if err != nil {
		return app.Credentials{}, translate(err)
	}
	return app.Credentials{
		BaseURL: creds.BaseURL, DeviceID: creds.DeviceID,
		Token: creds.Token, HostName: creds.HostName,
	}, nil
}

// RevokeDevice asks the desktop to delete this device's pairing. The desktop
// revokes the token before answering, so callers must drop their credentials
// as soon as the request succeeds.
func (c *Client) RevokeDevice(ctx context.Context) error {
	_, err := c.c.Post(ctx, "/api/pair/revoke", client.Object{})
	return translate(err)
}

func (c *Client) Close() error { return nil }

// State fetches one dashboard snapshot.
func (c *Client) State(ctx context.Context) (app.State, error) {
	obj, err := c.c.State(ctx)
	if err != nil {
		return app.State{}, translate(err)
	}
	var raw struct {
		HostName          string             `json:"hostName"`
		Projects          []wireProject      `json:"projects"`
		Sessions          []wireSession      `json:"sessions"`
		Runtimes          []wireRuntime      `json:"runtimes"`
		PendingUIRequests []wirePendingUIReq `json:"pendingUiRequests"`
	}
	if err := decode(obj, &raw); err != nil {
		return app.State{}, err
	}
	st := app.State{HostName: raw.HostName, ServerTime: time.Now()}
	for _, p := range raw.Projects {
		st.Projects = append(st.Projects, app.Project{ID: p.ID, Name: p.Name, Path: p.Path})
	}
	live := map[string]wireRuntime{}
	for _, r := range raw.Runtimes {
		live[r.SessionID] = r
		target := app.Target{SessionID: r.SessionID, AgentID: r.AgentID, RuntimeGeneration: r.RuntimeGeneration}
		st.Runtimes = append(st.Runtimes, app.Runtime{
			SessionID: target.SessionID, AgentID: target.AgentID,
			RuntimeGeneration: target.RuntimeGeneration,
			Status:            r.Status, Activity: r.Activity,
		})
	}
	for _, s := range raw.Sessions {
		item := app.Session{
			ID: s.ID, ProjectID: s.ProjectID, ProjectPath: s.ProjectPath,
			Title: s.Title, Preview: s.Preview, Status: s.Status, Backend: s.Backend,
			ModelID: s.modelID(), Thinking: s.ThinkingLevel, Permission: s.PermissionPreset,
			MessageCount: s.MessageCount, UpdatedAt: millis(s.UpdatedAt), SideTask: s.SideTask,
		}
		if r, ok := live[s.ID]; ok {
			item.Running = runtimeLive(r.Status)
			item.RunStatus = r.Status
			item.AgentID = r.AgentID
			item.RuntimeGeneration = r.RuntimeGeneration
		}
		st.Sessions = append(st.Sessions, item)
	}
	for _, p := range raw.PendingUIRequests {
		a := app.Approval{
			SessionID: p.SessionID, RequestID: p.RequestID, AgentID: p.AgentID,
			RuntimeGeneration: p.RuntimeGeneration, Title: p.Title, Detail: p.Detail,
		}
		if a.Detail == "" {
			a.Detail = p.Placeholder
		}
		for _, o := range p.Options {
			a.Options = append(a.Options, app.ApprovalOption{Label: o, Value: o})
		}
		st.Approvals = append(st.Approvals, a)
	}
	return st, nil
}

// Messages fetches a conversation's newest page and its older-page cursor.
func (c *Client) Messages(ctx context.Context, sessionID string) (app.MessagePage, error) {
	return c.history(ctx, sessionID, nil, 40)
}

// Earlier asks for the next older page using the host's cursor.
func (c *Client) Earlier(ctx context.Context, sessionID string, before int) (app.MessagePage, error) {
	cursor := before
	return c.history(ctx, sessionID, &cursor, 40)
}

func (c *Client) history(ctx context.Context, sessionID string, before *int, size int) (app.MessagePage, error) {
	page, err := c.c.History(ctx, sessionID, before, size)
	if err != nil {
		return app.MessagePage{}, translate(err)
	}
	msgs, err := projectMessages(page.Messages)
	if err != nil {
		return app.MessagePage{}, err
	}
	return app.MessagePage{Messages: msgs, Total: page.Total, NextBefore: page.NextBefore}, nil
}

// Watch relays the shared client's reconnecting SSE watcher. The library owns
// reconnect backoff and refreshes a 40-row snapshot on (re)connect and after
// every turn; this method only projects pages and event kinds.
func (c *Client) Watch(ctx context.Context, sessionID string, emit func(app.ChatEvent)) error {
	if emit == nil {
		return translate(client.ErrInvalid)
	}
	return translate(c.c.Watch(ctx, sessionID, func(event client.Event) {
		out := app.ChatEvent{Kind: event.Kind}
		if event.Page != nil {
			out.Messages, _ = projectMessages(event.Page.Messages)
			out.Total = event.Page.Total
			out.NextBefore = event.Page.NextBefore
		}
		emit(out)
	}))
}

// projectMessages folds tool rows into their assistant turn and maps the
// desktop's history objects onto the UI's messages.
func projectMessages(messages []client.Object) ([]app.Message, error) {
	var raw struct {
		Messages []wireMessage `json:"messages"`
	}
	if err := decode(client.Object{"messages": messages}, &raw); err != nil {
		return nil, err
	}
	out := make([]app.Message, 0, len(raw.Messages))
	for _, m := range raw.Messages {
		msg := app.Message{
			ID: m.ID, Role: m.Role, Text: m.Text, Thinking: m.Thinking,
			CreatedAt: millis(m.Timestamp),
		}
		for _, img := range m.Images {
			if src := imageSource(img); src != "" {
				msg.Images = append(msg.Images, src)
			}
		}
		if m.StopReason == "pending" {
			msg.Pending = true
		}
		if m.StopReason == "aborted" && strings.TrimSpace(m.Text) == "" {
			msg.Text = "已中止"
		}
		if m.Role == "tool" {
			tool := app.Tool{Name: metaText(m.Meta, "toolName"), Status: metaText(m.Meta, "status"), Output: firstNonEmpty(metaText(m.Meta, "fullText"), m.Text)}
			if args, ok := m.Meta["args"]; ok {
				if b, err := json.Marshal(args); err == nil {
					tool.Detail = truncate(string(b), 2000)
				}
			}
			tool.IsError = tool.Status == "error" || tool.Status == "failed"
			for i := len(out) - 1; i >= 0; i-- {
				if out[i].Role == "assistant" {
					out[i].Tools = append(out[i].Tools, tool)
					break
				}
			}
			continue
		}
		out = append(out, msg)
	}
	return out, nil
}

func (c *Client) SendPrompt(ctx context.Context, in app.SendInput) error {
	id := in.MessageID
	if id == "" {
		id = messageID()
	}
	return translate(c.c.Send(ctx, in.Target.SessionID, id, in.Prompt, nil, nil))
}

func (c *Client) Abort(ctx context.Context, t app.Target) error {
	return c.runtime(ctx, t, "abort", nil)
}

func (c *Client) Restart(ctx context.Context, t app.Target) error {
	return c.runtime(ctx, t, "restart", nil)
}

func (c *Client) Compact(ctx context.Context, t app.Target, prompt string) error {
	params := client.Object{}
	if prompt != "" {
		params["prompt"] = prompt
	}
	return c.runtime(ctx, t, "compact", params)
}

func (c *Client) Respond(ctx context.Context, sessionID string, a app.Approval, value string) error {
	resp := client.Object{}
	switch {
	case value == app.ApprovalCancel || strings.EqualFold(value, "cancel"):
		resp["cancelled"] = true
	case a.Method == "confirm" || len(a.Options) == 0:
		confirmed := value == app.ApprovalAllow || strings.EqualFold(value, "allow") || strings.EqualFold(value, "yes")
		if len(a.Options) > 0 {
			confirmed = value == a.Options[0].Value
		}
		resp["confirmed"] = confirmed
	default:
		resp["value"] = value
	}
	return translate(c.c.Respond(ctx, client.Target{
		SessionID: sessionID, AgentID: a.AgentID, RuntimeGeneration: int64(a.RuntimeGeneration),
	}, a.RequestID, resp))
}

// UseAgent creates a draft through the official agent binding route, which
// validates the preset and binds the new session before returning.
func (c *Client) UseAgent(ctx context.Context, agentID, projectID string) (app.Session, error) {
	obj, err := c.c.UseAgent(ctx, agentID, projectID)
	if err != nil {
		return app.Session{}, translate(err)
	}
	return projectSession(obj, projectID)
}

func (c *Client) CreateSession(ctx context.Context, in app.CreateSessionInput) (app.Session, error) {
	prefs := client.Object{"projectId": in.ProjectID}
	if in.Title != "" {
		prefs["title"] = in.Title
	}
	if in.ModelID != "" {
		prefs["model"] = in.ModelID
	}
	if in.Thinking != "" {
		prefs["thinkingLevel"] = in.Thinking
	}
	if in.Permission != "" {
		prefs["permissionPreset"] = in.Permission
	}
	if in.AgentID != "" {
		prefs["agentPreset"] = in.AgentID
	}
	if in.Backend != "" {
		prefs["backend"] = in.Backend
	}
	obj, err := c.c.CreateSession(ctx, in.ProjectID, prefs)
	if err != nil {
		return app.Session{}, translate(err)
	}
	return projectSession(obj, in.ProjectID)
}

func projectSession(obj client.Object, projectID string) (app.Session, error) {
	var out struct {
		Session *wireSession `json:"session"`
	}
	if err := decode(obj, &out); err != nil {
		return app.Session{}, err
	}
	if out.Session == nil {
		return app.Session{ProjectID: projectID, Status: "draft"}, nil
	}
	return app.Session{ID: out.Session.ID, ProjectID: out.Session.ProjectID, Title: out.Session.Title, Status: out.Session.Status}, nil
}

func (c *Client) UpdateSession(ctx context.Context, sessionID string, patch app.SessionPatch) error {
	body := client.Object{}
	if patch.Title != nil {
		body["title"] = *patch.Title
	}
	if patch.Model != nil {
		body["model"] = client.Object{"provider": patch.Model.Provider, "modelId": patch.Model.ID, "modelName": patch.Model.Name}
	}
	if patch.Thinking != nil {
		body["thinkingLevel"] = *patch.Thinking
	}
	if patch.Permission != nil {
		body["permissionPreset"] = *patch.Permission
	}
	if patch.AgentID != nil {
		body["agentPreset"] = *patch.AgentID
	}
	if patch.Backend != nil {
		body["backend"] = *patch.Backend
	}
	_, err := c.c.UpdateSession(ctx, sessionID, body)
	return translate(err)
}

// ArchiveSession moves a conversation out of the catalog through the archive
// route, which also flushes the desktop catalog and runtime.
func (c *Client) ArchiveSession(ctx context.Context, sessionID string) (int, error) {
	obj, err := c.c.Post(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/archive", client.Object{})
	if err != nil {
		return 0, translate(err)
	}
	leftover, _ := obj["leftoverCount"].(float64)
	return int(leftover), nil
}

func (c *Client) Archived(ctx context.Context) ([]app.ArchivedSession, error) {
	obj, err := c.c.Get(ctx, "/api/sessions/archived")
	if err != nil {
		return nil, translate(err)
	}
	var raw struct {
		Sessions []struct {
			ArchiveID string `json:"archiveId"`
			Title     string `json:"title"`
			ProjectID string `json:"projectId"`
			Backend   string `json:"backend"`
			UpdatedAt int64  `json:"updatedAt"`
		} `json:"sessions"`
	}
	if err := decode(obj, &raw); err != nil {
		return nil, err
	}
	out := make([]app.ArchivedSession, 0, len(raw.Sessions))
	for _, s := range raw.Sessions {
		out = append(out, app.ArchivedSession{ArchiveID: s.ArchiveID, Title: s.Title, ProjectID: s.ProjectID, Backend: s.Backend, UpdatedAt: millis(s.UpdatedAt)})
	}
	return out, nil
}

func (c *Client) RestoreArchived(ctx context.Context, archiveID string) error {
	_, err := c.c.Post(ctx, "/api/sessions/"+url.PathEscape(archiveID)+"/restore", client.Object{})
	return translate(err)
}

func (c *Client) CopySession(ctx context.Context, sessionID string) (app.Session, error) {
	obj, err := c.c.CopySession(ctx, sessionID)
	if err != nil {
		return app.Session{}, translate(err)
	}
	var out struct {
		Session *wireSession `json:"session"`
	}
	if err := decode(obj, &out); err != nil || out.Session == nil {
		return app.Session{}, errors.New("复制成功但未返回新会话")
	}
	return app.Session{ID: out.Session.ID, ProjectID: out.Session.ProjectID, Title: out.Session.Title}, nil
}

func (c *Client) DeleteSession(ctx context.Context, sessionID string) error {
	return translate(c.c.DeleteSession(ctx, sessionID))
}

func (c *Client) Models(ctx context.Context, sessionID string) ([]app.ModelGroup, error) {
	obj, err := c.c.Post(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/runtime/models", client.Object{})
	if err != nil {
		return nil, translate(err)
	}
	return normalizeModels(anyObject(obj)), nil
}

// SetModel activates a cold session first and uses the runtime target the
// desktop returns; a cold target has no agentId/generation and would 400.
func (c *Client) SetModel(ctx context.Context, t app.Target, provider, modelID, modelName string) error {
	if t.AgentID == "" || t.RuntimeGeneration == 0 {
		obj, err := c.c.Activate(ctx, t.SessionID)
		if err != nil {
			return translate(err)
		}
		actual, err := activatedTarget(obj, t.SessionID)
		if err != nil {
			return err
		}
		t = actual
	}
	return c.runtime(ctx, t, "model", client.Object{"provider": provider, "modelId": modelID, "modelName": modelName})
}

// activatedTarget reads the SessionRuntimeInfo wrapped in {result: ...} and
// falls back to a {target: ...} envelope used by some host versions.
func activatedTarget(obj client.Object, sessionID string) (app.Target, error) {
	for _, key := range []string{"result", "runtime", "target"} {
		if nested, ok := obj[key].(map[string]any); ok {
			obj = nested
			break
		}
	}
	var raw struct {
		SessionID         string `json:"sessionId"`
		AgentID           string `json:"agentId"`
		RuntimeGeneration int64  `json:"runtimeGeneration"`
	}
	if err := decode(obj, &raw); err != nil {
		return app.Target{}, err
	}
	if raw.SessionID == "" {
		raw.SessionID = sessionID
	}
	if raw.SessionID != sessionID || raw.AgentID == "" || raw.RuntimeGeneration < 0 {
		return app.Target{}, errors.New("桌面激活会话后没有返回可用的 runtime target")
	}
	return app.Target{SessionID: raw.SessionID, AgentID: raw.AgentID, RuntimeGeneration: int(raw.RuntimeGeneration)}, nil
}

func (c *Client) SetThinking(ctx context.Context, t app.Target, level string) error {
	return c.runtime(ctx, t, "thinking", client.Object{"level": level})
}

func (c *Client) SetPermission(ctx context.Context, t app.Target, preset string) error {
	return c.runtime(ctx, t, "permission", client.Object{"preset": preset})
}

func (c *Client) Agents(ctx context.Context) ([]app.AgentPreset, error) {
	obj, err := c.c.Agents(ctx)
	if err != nil {
		return nil, translate(err)
	}
	var raw struct {
		Agents []struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			Description  string `json:"description"`
			Icon         string `json:"icon"`
			SystemPrompt string `json:"systemPrompt"`
			Category     string `json:"category"`
			Backend      string `json:"backend"`
			Builtin      bool   `json:"builtin"`
		} `json:"agents"`
		Profiles []struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			Description  string `json:"description"`
			Icon         string `json:"icon"`
			SystemPrompt string `json:"systemPrompt"`
			Category     string `json:"category"`
			Backend      string `json:"backend"`
			Builtin      bool   `json:"builtin"`
		} `json:"profiles"`
	}
	if err := decode(obj, &raw); err != nil {
		return nil, err
	}
	out := make([]app.AgentPreset, 0, len(raw.Agents)+len(raw.Profiles))
	for _, a := range raw.Agents {
		out = append(out, app.AgentPreset{ID: a.ID, Name: a.Name, Description: a.Description, Icon: a.Icon, SystemPrompt: a.SystemPrompt, Category: a.Category, Backend: a.Backend, Builtin: a.Builtin})
	}
	for _, a := range raw.Profiles {
		out = append(out, app.AgentPreset{ID: a.ID, Name: a.Name, Description: a.Description, Icon: a.Icon, SystemPrompt: a.SystemPrompt, Category: a.Category, Backend: a.Backend, Builtin: a.Builtin})
	}
	return out, nil
}

func (c *Client) CreateAgent(ctx context.Context, in app.AgentPatch) (app.AgentPreset, error) {
	obj, err := c.c.Post(ctx, "/api/agents", agentBody(in))
	if err != nil {
		return app.AgentPreset{}, translate(err)
	}
	return projectAgent(obj)
}

func (c *Client) UpdateAgent(ctx context.Context, id string, in app.AgentPatch) (app.AgentPreset, error) {
	obj, err := c.c.Post(ctx, "/api/agents/"+url.PathEscape(id)+"/update", agentBody(in))
	if err != nil {
		return app.AgentPreset{}, translate(err)
	}
	return projectAgent(obj)
}

func (c *Client) DeleteAgent(ctx context.Context, id string) error {
	obj, err := c.c.Post(ctx, "/api/agents/"+url.PathEscape(id)+"/delete", client.Object{})
	if err != nil {
		return translate(err)
	}
	if deleted, _ := obj["deleted"].(bool); !deleted {
		return errors.New("桌面没有删除这个 Agent")
	}
	return nil
}

func agentBody(in app.AgentPatch) client.Object {
	body := client.Object{}
	for key, value := range map[string]string{
		"name": in.Name, "description": in.Description, "icon": in.Icon,
		"systemPrompt": in.SystemPrompt, "category": in.Category, "backend": in.Backend,
	} {
		if value != "" {
			body[key] = value
		}
	}
	return body
}

func projectAgent(obj client.Object) (app.AgentPreset, error) {
	var out struct {
		Agent *struct {
			ID           string `json:"id"`
			Name         string `json:"name"`
			Description  string `json:"description"`
			Icon         string `json:"icon"`
			SystemPrompt string `json:"systemPrompt"`
			Category     string `json:"category"`
			Backend      string `json:"backend"`
			Builtin      bool   `json:"builtin"`
		} `json:"agent"`
	}
	if err := decode(obj, &out); err != nil {
		return app.AgentPreset{}, err
	}
	if out.Agent == nil {
		return app.AgentPreset{}, errors.New("桌面没有返回 Agent")
	}
	a := out.Agent
	return app.AgentPreset{ID: a.ID, Name: a.Name, Description: a.Description, Icon: a.Icon, SystemPrompt: a.SystemPrompt, Category: a.Category, Backend: a.Backend, Builtin: a.Builtin}, nil
}

func (c *Client) runtime(ctx context.Context, t app.Target, action string, params client.Object) error {
	_, err := c.c.Runtime(ctx, client.Target{
		SessionID: t.SessionID, AgentID: t.AgentID, RuntimeGeneration: int64(t.RuntimeGeneration),
	}, action, params)
	return translate(err)
}

// translate keeps the app's sentinel errors and turns client errors into text
// a phone screen can show.
func translate(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, client.ErrRevoked):
		return fmt.Errorf("%w：配对已失效（HTTP 401），请重新配对", app.ErrRevoked)
	case errors.Is(err, client.ErrProtocol):
		return errors.New("桌面返回了无法识别的响应，请确认 PiDeck 版本")
	case errors.Is(err, client.ErrInvalid):
		return errors.New("配对链接或地址无效：需要 https 地址和 8 位短码")
	case errors.Is(err, client.ErrBusy):
		return errors.New("上一条消息还在发送，请稍候")
	case errors.Is(err, client.ErrRejected):
		return errors.New("桌面拒绝了这次操作")
	case errors.Is(err, client.ErrNetwork):
		return errors.New("连不上桌面：检查地址、网络或 Tailscale 状态")
	}
	var status client.HTTPError
	if errors.As(err, &status) {
		return fmt.Errorf("桌面返回 HTTP %d", int(status))
	}
	return err
}

// messageID is unique per turn and reused only by the client's retry path.
func messageID() string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("mobile-%d", time.Now().UnixNano())
	}
	return "mobile-" + hex.EncodeToString(b[:])
}

func decode(obj client.Object, out any) error {
	data, err := json.Marshal(obj)
	if err != nil {
		return fmt.Errorf("响应无法解析: %w", err)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("响应无法解析: %w", err)
	}
	return nil
}

func anyObject(obj client.Object) any { return map[string]any(obj) }

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func metaText(meta map[string]any, key string) string {
	if meta == nil {
		return ""
	}
	if v, ok := meta[key].(string); ok {
		return v
	}
	return ""
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// ---- wire shapes (subset of the desktop's JSON) ----

type wireProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

type wireSession struct {
	ID               string `json:"id"`
	ProjectID        string `json:"projectId"`
	ProjectPath      string `json:"projectPath"`
	Title            string `json:"title"`
	Preview          string `json:"preview"`
	Status           string `json:"status"`
	Backend          string `json:"backend"`
	ThinkingLevel    string `json:"thinkingLevel"`
	PermissionPreset string `json:"permissionPreset"`
	MessageCount     int    `json:"messageCount"`
	UpdatedAt        int64  `json:"updatedAt"`
	CreatedAt        int64  `json:"createdAt"`
	SideTask         bool   `json:"sideTask"`
	Model            *struct {
		Provider string `json:"provider"`
		ModelID  string `json:"modelId"`
		Model    string `json:"model"`
	} `json:"model"`
}

func (s wireSession) modelID() string {
	if s.Model == nil {
		return ""
	}
	if s.Model.ModelID != "" {
		if s.Model.Provider != "" {
			return s.Model.Provider + "/" + s.Model.ModelID
		}
		return s.Model.ModelID
	}
	return s.Model.Model
}

type wireRuntime struct {
	SessionID         string `json:"sessionId"`
	AgentID           string `json:"agentId"`
	RuntimeGeneration int    `json:"runtimeGeneration"`
	Status            string `json:"status"`
	Activity          string `json:"activity"`
}

type wirePendingUIReq struct {
	SessionID         string   `json:"sessionId"`
	AgentID           string   `json:"agentId"`
	RuntimeGeneration int      `json:"runtimeGeneration"`
	RequestID         string   `json:"requestId"`
	Method            string   `json:"method"`
	Title             string   `json:"title"`
	Options           []string `json:"options"`
	Placeholder       string   `json:"placeholder"`
	Detail            string   `json:"detail"`
}

type wireMessage struct {
	ID         string            `json:"id"`
	Role       string            `json:"role"`
	Text       string            `json:"text"`
	Thinking   string            `json:"thinking"`
	Timestamp  int64             `json:"timestamp"`
	StopReason string            `json:"stopReason"`
	Meta       map[string]any    `json:"meta"`
	Images     []json.RawMessage `json:"images"`
}

func imageSource(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var img struct {
		URL      string `json:"url"`
		Data     string `json:"data"`
		MimeType string `json:"mimeType"`
		Type     string `json:"type"`
	}
	if json.Unmarshal(raw, &img) != nil {
		return ""
	}
	if img.URL != "" {
		return img.URL
	}
	if img.Data != "" {
		mime := firstNonEmpty(img.MimeType, img.Type, "image/png")
		return "data:" + mime + ";base64," + img.Data
	}
	return ""
}

func millis(v int64) time.Time {
	if v <= 0 {
		return time.Time{}
	}
	if v < 1e12 {
		v *= 1000
	}
	return time.UnixMilli(v)
}

func runtimeLive(status string) bool {
	switch strings.ToLower(status) {
	case "", "idle", "stopped", "exited", "done", "error", "failed":
		return false
	default:
		return true
	}
}

func normalizeModels(raw any) []app.ModelGroup {
	groups := []app.ModelGroup{}
	appendModel := func(provider, id, name string) {
		if id == "" {
			return
		}
		if name == "" {
			name = id
		}
		for i := range groups {
			if groups[i].Provider == provider {
				groups[i].Models = append(groups[i].Models, app.ModelOption{Provider: provider, ID: id, Name: name})
				return
			}
		}
		groups = append(groups, app.ModelGroup{Provider: provider, Models: []app.ModelOption{{Provider: provider, ID: id, Name: name}}})
	}
	var walk func(v any)
	walk = func(v any) {
		switch val := v.(type) {
		case []any:
			for _, item := range val {
				walk(item)
			}
		case map[string]any:
			provider := str(val["provider"])
			if id := str(val["id"]); id != "" {
				appendModel(provider, id, firstNonEmpty(str(val["name"]), str(val["label"])))
				return
			}
			if id := str(val["modelId"]); id != "" {
				appendModel(provider, id, firstNonEmpty(str(val["name"]), str(val["modelName"])))
				return
			}
			if models, ok := val["models"].([]any); ok {
				for _, m := range models {
					walk(m)
				}
				return
			}
		}
	}
	walk(raw)
	return groups
}

func str(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	if n, ok := v.(float64); ok {
		return strconv.FormatFloat(n, 'f', -1, 64)
	}
	return ""
}
