package client

import (
	"context"
	"errors"
	"net/url"
	"strconv"
	"strings"
)

type Target struct {
	SessionID         string `json:"sessionId"`
	AgentID           string `json:"agentId"`
	RuntimeGeneration int64  `json:"runtimeGeneration"`
}

type Page struct {
	Messages      []Object `json:"messages"`
	Total         int      `json:"total"`
	NextBefore    *int     `json:"nextBefore"`
	Unavailable   any      `json:"unavailable"`
	Model         Object   `json:"model"`
	ThinkingLevel string   `json:"thinkingLevel"`
}

var ErrRejected = errors.New("PiDeck host rejected operation")

func segment(id string) string {
	if strings.TrimSpace(id) == "" || id == "." || id == ".." {
		return ""
	}
	return url.PathEscape(id)
}

func sessionPath(id, action string) string {
	return "/api/sessions/" + segment(id) + "/" + action
}

func (client *Client) request(ctx context.Context, path string, body Object) (Object, error) {
	var result Object
	err := client.do(ctx, path, body, &result)
	if err != nil {
		return nil, err
	}
	if result == nil {
		return nil, ErrProtocol
	}
	if ok, exists := result["ok"].(bool); exists && !ok {
		return nil, ErrRejected
	}
	if nested, ok := result["result"].(Object); ok && nested["ok"] == false {
		return nil, ErrRejected
	}
	return result, nil
}

func (client *Client) Get(ctx context.Context, path string) (Object, error) {
	return client.request(ctx, path, nil)
}

func (client *Client) Post(ctx context.Context, path string, body Object) (Object, error) {
	if body == nil {
		body = Object{}
	}
	return client.request(ctx, path, body)
}

func (client *Client) State(ctx context.Context) (Object, error) {
	return client.Get(ctx, "/api/state")
}

func (client *Client) Agents(ctx context.Context) (Object, error) {
	return client.Get(ctx, "/api/agents")
}

func (client *Client) UseAgent(ctx context.Context, id, projectID string) (Object, error) {
	return client.Post(ctx, "/api/agents/"+segment(id)+"/use", Object{"projectId": projectID})
}

func (client *Client) Models(ctx context.Context, force bool) (Object, error) {
	path := "/api/models"
	if force {
		path += "?force=1"
	}
	return client.Get(ctx, path)
}

func (client *Client) Sessions(ctx context.Context, projectID string) (Object, error) {
	return client.Get(ctx, "/api/projects/"+segment(projectID)+"/sessions/catalog")
}

func (client *Client) CreateSession(ctx context.Context, projectID string, preferences Object) (Object, error) {
	input := make(Object)
	for key, value := range preferences {
		input[key] = value
	}
	input["projectId"] = projectID
	return client.Post(ctx, "/api/sessions", input)
}

func (client *Client) UpdateSession(ctx context.Context, id string, patch Object) (Object, error) {
	return client.Post(ctx, sessionPath(id, "update"), patch)
}

func (client *Client) CopySession(ctx context.Context, id string) (Object, error) {
	return client.Post(ctx, sessionPath(id, "copy"), nil)
}

func (client *Client) DeleteSession(ctx context.Context, id string) error {
	result, err := client.Post(ctx, sessionPath(id, "delete"), nil)
	if err == nil && result["deleted"] != true {
		return ErrRejected
	}
	return err
}

func (client *Client) Search(ctx context.Context, id, query string) (Object, error) {
	return client.Get(ctx, sessionPath(id, "search?q="+url.QueryEscape(query)))
}

func (client *Client) History(ctx context.Context, id string, before *int, pageSize int) (Page, error) {
	params := url.Values{}
	if before != nil {
		params.Set("before", strconv.Itoa(*before))
	}
	if pageSize > 0 {
		params.Set("pageSize", strconv.Itoa(pageSize))
	}
	var page Page
	err := client.do(ctx, sessionPath(id, "messages/page?")+params.Encode(), nil, &page)
	if err == nil && (page.Messages == nil || page.NextBefore != nil && (*page.NextBefore < 0 || before != nil && *page.NextBefore >= *before)) {
		return Page{}, ErrProtocol
	}
	return page, err
}

func (client *Client) Activate(ctx context.Context, id string) (Object, error) {
	return client.Post(ctx, sessionPath(id, "runtime/activate"), nil)
}

func (client *Client) Runtime(ctx context.Context, target Target, action string, params Object) (Object, error) {
	if target.AgentID == "" || target.RuntimeGeneration < 0 {
		return nil, ErrInvalid
	}
	input := make(Object)
	for key, value := range params {
		input[key] = value
	}
	input["target"] = target
	return client.Post(ctx, sessionPath(target.SessionID, "runtime/"+segment(action)), input)
}

func (client *Client) Respond(ctx context.Context, target Target, requestID string, response Object) error {
	if target.SessionID == "" || target.AgentID == "" || requestID == "" || response == nil {
		return ErrInvalid
	}
	_, err := client.Post(ctx, "/api/ui-response", Object{"sessionId": target.SessionID, "agentId": target.AgentID, "runtimeGeneration": target.RuntimeGeneration, "requestId": requestID, "response": response})
	return err
}

func (client *Client) SecurityLevel(ctx context.Context, id string, level *string) (Object, error) {
	return client.Post(ctx, sessionPath(id, "security-level"), Object{"levelId": level})
}

func (client *Client) Todo(ctx context.Context, id string) (Object, error) {
	return client.Get(ctx, sessionPath(id, "todo"))
}

func (client *Client) Subagents(ctx context.Context, id, backend string) (Object, error) {
	path := "subagents"
	if backend == "dsh" {
		path = "dsh/subagents"
	}
	return client.Get(ctx, sessionPath(id, path))
}
