// Package transport talks to a PiDeck desktop over its web API. It is the one
// place HTTP lives: screens call app.Service, never this package directly.
//
// Authentication is a device token minted by pairing (POST /api/pair with the
// eight digit code) and sent as "Authorization: Bearer <token>". Every request
// carries a timeout; failures are classified for the reconnect ladder.
package transport

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"pideck/mobile/internal/app"
)

const userAgent = "PiDeckMobile/0.1"

// Client implements app.Service against one desktop.
type Client struct {
	base     string
	token    string
	deviceID string
	hostName string
	hc       *http.Client
}

// New builds a service for stored credentials.
func New(c app.Credentials) *Client {
	return &Client{
		base:     strings.TrimRight(c.BaseURL, "/"),
		token:    c.Token,
		deviceID: c.DeviceID,
		hostName: c.HostName,
		hc:       &http.Client{Timeout: 25 * time.Second},
	}
}

// HostName is the desktop name learned at pairing, for the connect screen.
func (c *Client) HostName() string { return c.hostName }

// Pair exchanges a one-time code for this device's credentials.
func Pair(ctx context.Context, baseURL, code, deviceName string) (app.Credentials, error) {
	base := strings.TrimRight(baseURL, "/")
	if base == "" || code == "" {
		return app.Credentials{}, errors.New("缺少入口地址或配对码")
	}
	body := map[string]any{
		"code":       code,
		"deviceName": deviceName,
		"platform":   "mobile",
		"client":     userAgent,
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return app.Credentials{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/pair", bytes.NewReader(payload))
	if err != nil {
		return app.Credentials{}, err
	}
	req.Header.Set("content-type", "application/json")
	req.Header.Set("user-agent", userAgent)
	hc := &http.Client{Timeout: 20 * time.Second}
	res, err := hc.Do(req)
	if err != nil {
		return app.Credentials{}, err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusNotFound {
		return app.Credentials{}, fmt.Errorf("配对码无效或已过期（HTTP %d）", res.StatusCode)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return app.Credentials{}, serverError(res.StatusCode, data)
	}
	var out struct {
		DeviceID string `json:"deviceId"`
		Token    string `json:"token"`
		HostName string `json:"hostName"`
		Device   *struct {
			ID    string `json:"id"`
			Token string `json:"token"`
		} `json:"device"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal(data, &out); err != nil {
		return app.Credentials{}, fmt.Errorf("配对响应无法解析: %w", err)
	}
	if out.Error != "" {
		return app.Credentials{}, errors.New(out.Error)
	}
	creds := app.Credentials{BaseURL: base}
	if out.Device != nil {
		creds.DeviceID, creds.Token = out.Device.ID, out.Device.Token
	}
	if creds.DeviceID == "" {
		creds.DeviceID = out.DeviceID
	}
	if creds.Token == "" {
		creds.Token = out.Token
	}
	if creds.DeviceID == "" || creds.Token == "" {
		return app.Credentials{}, errors.New("配对响应缺少设备凭据")
	}
	creds.HostName = out.HostName
	return creds, nil
}

// Revoke asks the desktop to forget this device.
func (c *Client) RevokeDevice(ctx context.Context) error {
	return c.post(ctx, "/api/devices/"+url.PathEscape(c.deviceID)+"/revoke", nil, nil)
}

// Close releases idle connections.
func (c *Client) Close() error {
	c.hc.CloseIdleConnections()
	return nil
}

// State fetches one dashboard snapshot.
func (c *Client) State(ctx context.Context) (app.State, error) {
	var raw struct {
		HostName          string             `json:"hostName"`
		Projects          []wireProject      `json:"projects"`
		Sessions          []wireSession      `json:"sessions"`
		Runtimes          []wireRuntime      `json:"runtimes"`
		PendingUIRequests []wirePendingUIReq `json:"pendingUiRequests"`
	}
	if err := c.get(ctx, "/api/state", &raw); err != nil {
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
			RuntimeGeneration: p.RuntimeGeneration, Title: p.Title, Detail: p.Placeholder,
		}
		for _, o := range p.Options {
			a.Options = append(a.Options, app.ApprovalOption{Label: o, Value: o})
		}
		st.Approvals = append(st.Approvals, a)
	}
	return st, nil
}

// Messages fetches a conversation's visible history.
func (c *Client) Messages(ctx context.Context, sessionID string) ([]app.Message, error) {
	var raw struct {
		Messages []wireMessage `json:"messages"`
	}
	if err := c.get(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/messages", &raw); err != nil {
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
	body := map[string]any{
		"message":   in.Prompt,
		"requestId": fmt.Sprintf("mobile-%d", time.Now().UnixNano()),
	}
	if _, err := c.runtimeCommand(ctx, in.Target, "", body, false); err != nil {
		return err
	}
	return nil
}

func (c *Client) Abort(ctx context.Context, t app.Target) error {
	_, err := c.runtimeCommand(ctx, t, "abort", nil, false)
	return err
}

func (c *Client) Restart(ctx context.Context, t app.Target) error {
	_, err := c.runtimeCommand(ctx, t, "restart", nil, false)
	return err
}

func (c *Client) Compact(ctx context.Context, t app.Target, prompt string) error {
	body := map[string]any{}
	if prompt != "" {
		body["prompt"] = prompt
	}
	_, err := c.runtimeCommand(ctx, t, "compact", body, false)
	return err
}

func (c *Client) Respond(ctx context.Context, sessionID string, a app.Approval, value string) error {
	resp := map[string]any{}
	switch {
	case strings.EqualFold(value, "__cancel__"):
		resp["cancelled"] = true
	case a.Method == "confirm" || len(a.Options) == 0:
		resp["confirmed"] = value == "__yes__"
	default:
		resp["value"] = value
	}
	return c.post(ctx, "/api/ui-response", map[string]any{
		"sessionId": sessionID, "requestId": a.RequestID,
		"agentId": a.AgentID, "runtimeGeneration": a.RuntimeGeneration,
		"response": resp,
	}, nil)
}

func (c *Client) CreateSession(ctx context.Context, in app.CreateSessionInput) (app.Session, error) {
	body := map[string]any{"projectId": in.ProjectID}
	if in.Title != "" {
		body["title"] = in.Title
	}
	if in.ModelID != "" {
		body["model"] = in.ModelID
	}
	if in.Thinking != "" {
		body["thinkingLevel"] = in.Thinking
	}
	if in.Permission != "" {
		body["permissionPreset"] = in.Permission
	}
	if in.AgentID != "" {
		body["agentPreset"] = in.AgentID
	}
	if in.Backend != "" {
		body["backend"] = in.Backend
	}
	var out struct {
		Session *wireSession `json:"session"`
	}
	if err := c.post(ctx, "/api/sessions", body, &out); err != nil {
		return app.Session{}, err
	}
	if out.Session == nil {
		return app.Session{ProjectID: in.ProjectID, Title: in.Title, Status: "draft"}, nil
	}
	return app.Session{ID: out.Session.ID, ProjectID: out.Session.ProjectID, Title: out.Session.Title, Status: out.Session.Status}, nil
}

func (c *Client) UpdateSession(ctx context.Context, sessionID string, patch app.SessionPatch) error {
	body := map[string]any{}
	if patch.Title != nil {
		body["title"] = *patch.Title
	}
	if patch.Model != nil {
		body["model"] = map[string]string{"provider": patch.Model.Provider, "modelId": patch.Model.ID, "modelName": patch.Model.Name}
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
	return c.post(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/update", body, nil)
}

func (c *Client) CopySession(ctx context.Context, sessionID string) (app.Session, error) {
	var out struct {
		Session *wireSession `json:"session"`
	}
	if err := c.post(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/copy", nil, &out); err != nil {
		return app.Session{}, err
	}
	if out.Session == nil {
		return app.Session{}, errors.New("复制成功但未返回新会话")
	}
	return app.Session{ID: out.Session.ID, ProjectID: out.Session.ProjectID, Title: out.Session.Title}, nil
}

func (c *Client) DeleteSession(ctx context.Context, sessionID string) error {
	return c.post(ctx, "/api/sessions/"+url.PathEscape(sessionID)+"/delete", nil, nil)
}

func (c *Client) Models(ctx context.Context, sessionID string) ([]app.ModelGroup, error) {
	raw, err := c.runtimeCommand(ctx, app.Target{SessionID: sessionID}, "models", nil, false)
	if err != nil {
		return nil, err
	}
	return normalizeModels(raw), nil
}

func (c *Client) SetModel(ctx context.Context, t app.Target, provider, modelID, modelName string) error {
	_, err := c.runtimeCommand(ctx, t, "model", map[string]any{
		"provider": provider, "modelId": modelID, "modelName": modelName,
	}, false)
	return err
}

func (c *Client) SetThinking(ctx context.Context, t app.Target, level string) error {
	_, err := c.runtimeCommand(ctx, t, "thinking", map[string]any{"level": level}, false)
	return err
}

func (c *Client) SetPermission(ctx context.Context, t app.Target, preset string) error {
	_, err := c.runtimeCommand(ctx, t, "permission", map[string]any{"preset": preset}, false)
	return err
}

func (c *Client) Agents(ctx context.Context) ([]app.AgentPreset, error) {
	var raw struct {
		Agents []struct {
			ID          string `json:"id"`
			Name        string `json:"name"`
			Description string `json:"description"`
			Backend     string `json:"backend"`
		} `json:"agents"`
		Profiles []struct {
			ID          string `json:"id"`
			Name        string `json:"name"`
			Description string `json:"description"`
			Backend     string `json:"backend"`
		} `json:"profiles"`
	}
	if err := c.get(ctx, "/api/agents", &raw); err != nil {
		return nil, err
	}
	out := make([]app.AgentPreset, 0, len(raw.Agents)+len(raw.Profiles))
	for _, a := range raw.Agents {
		out = append(out, app.AgentPreset{ID: a.ID, Name: a.Name, Description: a.Description, Backend: a.Backend})
	}
	for _, a := range raw.Profiles {
		out = append(out, app.AgentPreset{ID: a.ID, Name: a.Name, Description: a.Description, Backend: a.Backend})
	}
	return out, nil
}

// runtimeCommand posts /api/sessions/<id>/runtime/<action> and unwraps the
// desktop's SessionCommandResult envelope. action "" means the prompt endpoint.
func (c *Client) runtimeCommand(ctx context.Context, t app.Target, action string, extra map[string]any, _ bool) (any, error) {
	body := map[string]any{}
	if t.SessionID != "" {
		body["target"] = map[string]any{
			"sessionId": t.SessionID, "agentId": t.AgentID,
			"runtimeGeneration": t.RuntimeGeneration,
		}
	}
	for k, v := range extra {
		body[k] = v
	}
	path := "/api/sessions/" + url.PathEscape(t.SessionID) + "/prompt"
	if action != "" {
		path = "/api/sessions/" + url.PathEscape(t.SessionID) + "/runtime/" + action
	}
	var out struct {
		Result json.RawMessage `json:"result"`
	}
	if err := c.post(ctx, path, body, &out); err != nil {
		return nil, err
	}
	if len(out.Result) == 0 || string(out.Result) == "null" {
		return nil, nil
	}
	var envelope struct {
		OK    bool            `json:"ok"`
		Value json.RawMessage `json:"value"`
		Error *struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(out.Result, &envelope); err == nil {
		if !envelope.OK && envelope.Error != nil {
			msg := envelope.Error.Message
			if msg == "" {
				msg = envelope.Error.Code
			}
			return nil, errors.New(msg)
		}
		var value any
		_ = json.Unmarshal(envelope.Value, &value)
		return value, nil
	}
	var value any
	_ = json.Unmarshal(out.Result, &value)
	return value, nil
}

func (c *Client) get(ctx context.Context, path string, out any) error {
	return c.do(ctx, http.MethodGet, path, nil, out)
}

func (c *Client) post(ctx context.Context, path string, body any, out any) error {
	return c.do(ctx, http.MethodPost, path, body, out)
}

func (c *Client) do(ctx context.Context, method, path string, body, out any) error {
	var reader io.Reader
	if body != nil {
		payload, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(payload)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("accept", "application/json")
	req.Header.Set("user-agent", userAgent)
	if body != nil {
		req.Header.Set("content-type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("authorization", "Bearer "+c.token)
	}
	res, err := c.hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return fmt.Errorf("%w（HTTP %d）", app.ErrRevoked, res.StatusCode)
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return serverError(res.StatusCode, data)
	}
	if out == nil || len(bytes.TrimSpace(data)) == 0 {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("响应无法解析: %w", err)
	}
	return nil
}

func serverError(status int, data []byte) error {
	var payload struct {
		Message string `json:"message"`
		Error   string `json:"error"`
		Code    string `json:"code"`
	}
	msg := ""
	if json.Unmarshal(data, &payload) == nil {
		msg = firstNonEmpty(payload.Message, payload.Error, payload.Code)
	}
	msg = strings.TrimSpace(msg)
	if len(msg) > 200 {
		msg = msg[:200]
	}
	if msg == "" {
		msg = strings.TrimSpace(string(data))
		if len(msg) > 200 {
			msg = msg[:200]
		}
	}
	if msg == "" {
		return fmt.Errorf("桌面返回 HTTP %d", status)
	}
	return fmt.Errorf("桌面返回 HTTP %d：%s", status, msg)
}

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
