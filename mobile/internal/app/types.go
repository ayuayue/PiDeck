// Package app defines the data PiDeck mobile shows and the single boundary it
// uses to reach a desktop. The wire transport (the shared web client built by
// the Delta thread) lives behind Service; the UI never opens HTTP itself.
package app

import (
	"context"
	"errors"
	"time"
)

// Credentials are what the desktop hands back once a pairing code is accepted.
// The field names match the shared mobile client contract.
type Credentials struct {
	BaseURL  string
	DeviceID string
	Token    string
	HostName string
}

// Project is one workspace folder on the desktop.
type Project struct {
	ID   string
	Name string
	Path string
}

// Session is a conversation row. Title, preview and status come from the
// desktop's catalog; Run* mirror a live runtime when one exists.
type Session struct {
	ID                string
	ProjectID         string
	ProjectPath       string
	Title             string
	Preview           string
	Status            string
	Backend           string
	ModelID           string
	Thinking          string
	Permission        string
	MessageCount      int
	UpdatedAt         time.Time
	Running           bool
	RunStatus         string
	AgentID           string
	RuntimeGeneration int
	SideTask          bool
}

// Runtime is a live agent process on the desktop.
type Runtime struct {
	SessionID         string
	AgentID           string
	RuntimeGeneration int
	Status            string
	Activity          string
}

// Tool is one folded tool call inside an assistant turn.
type Tool struct {
	Name    string
	Status  string
	Detail  string
	Output  string
	IsError bool
}

// Message is one entry of a conversation. Images are absolute URLs the
// desktop serves; they are loaded lazily by the image view.
type Message struct {
	ID        string
	Role      string
	Text      string
	Thinking  string
	CreatedAt time.Time
	Tools     []Tool
	Images    []string
	Pending   bool
	Error     string
}

// Approval is a pending UI request from an agent.
type Approval struct {
	SessionID         string
	RequestID         string
	AgentID           string
	RuntimeGeneration int
	Method            string
	Title             string
	Detail            string
	Options           []ApprovalOption
}

// ApprovalOption is one answer a UI request offers.
type ApprovalOption struct {
	Label string
	Value string
}

// ModelOption is one selectable model.
type ModelOption struct {
	Provider string
	ID       string
	Name     string
}

// ModelGroup collects a provider's models.
type ModelGroup struct {
	Provider string
	Models   []ModelOption
}

// AgentPreset is one selectable agent definition.
type AgentPreset struct {
	ID           string
	Name         string
	Description  string
	Icon         string
	SystemPrompt string
	Category     string
	Backend      string
	Builtin      bool
}

// AgentPatch creates or edits an agent preset. Empty fields keep an existing
// value on edit; the desktop validates names and the system prompt length.
type AgentPatch struct {
	Name         string
	Description  string
	Icon         string
	SystemPrompt string
	Category     string
	Backend      string
}

// ArchivedSession is a conversation in the desktop archive.
type ArchivedSession struct {
	ArchiveID string
	Title     string
	ProjectID string
	Backend   string
	UpdatedAt time.Time
}

// State is one consistent look at the desktop.
type State struct {
	HostName   string
	Projects   []Project
	Sessions   []Session
	Runtimes   []Runtime
	Approvals  []Approval
	ServerTime time.Time
}

// Target identifies the live runtime a mutation applies to.
type Target struct {
	SessionID         string
	AgentID           string
	RuntimeGeneration int
}

// SendInput is one user turn. MessageID is the request idempotency key: a
// retry must reuse it so a host that accepted the turn does not duplicate it.
type SendInput struct {
	Target
	Prompt    string
	MessageID string
}

// Approval values shared by the UI and the transport. The desktop wire format
// uses these sentinels for confirmation cards.
const (
	ApprovalAllow  = "__yes__"
	ApprovalDeny   = "__no__"
	ApprovalCancel = "__cancel__"
)

// MessagePage is one history page. NextBefore is the cursor for older rows.
type MessagePage struct {
	Messages   []Message
	Total      int
	NextBefore *int
}

// ChatEvent is a live conversation signal from the desktop stream.
type ChatEvent struct {
	Kind       string
	Messages   []Message
	Total      int
	NextBefore *int
}

// SessionPatch changes persisted session metadata; nil fields stay as they are.
type SessionPatch struct {
	Title      *string
	Model      *ModelOption
	Thinking   *string
	Permission *string
	AgentID    *string
	Backend    *string
}

// CreateSessionInput creates a conversation in a project.
type CreateSessionInput struct {
	ProjectID  string
	Title      string
	ModelID    string
	Thinking   string
	Permission string
	AgentID    string
	Backend    string
}

// ErrNotPaired means no credentials are stored on this device.
var ErrNotPaired = errors.New("尚未连接桌面")

// ErrRevoked means the desktop rejected this device's token.
var ErrRevoked = errors.New("桌面已撤销这台设备的配对")

// Service is everything the screens need from the desktop. Implementations
// are safe for concurrent use; each call takes its own timeout.
type Service interface {
	// State returns the dashboard snapshot.
	State(ctx context.Context) (State, error)
	// Messages returns the newest page of a conversation.
	Messages(ctx context.Context, sessionID string) (MessagePage, error)
	// Earlier returns the page before cursor before.
	Earlier(ctx context.Context, sessionID string, before int) (MessagePage, error)
	// Watch follows a conversation's SSE stream until ctx ends, including
	// reconnect backoff. It emits "history" snapshots and live event kinds.
	Watch(ctx context.Context, sessionID string, emit func(ChatEvent)) error

	// SendPrompt starts a user turn.
	SendPrompt(ctx context.Context, in SendInput) error
	// Abort stops the running turn.
	Abort(ctx context.Context, target Target) error
	// Restart restarts the agent host behind a session.
	Restart(ctx context.Context, target Target) error
	// Compact compacts the session context.
	Compact(ctx context.Context, target Target, prompt string) error
	// Respond answers a pending approval.
	Respond(ctx context.Context, sessionID string, approval Approval, value string) error

	// CreateSession creates a draft conversation.
	CreateSession(ctx context.Context, in CreateSessionInput) (Session, error)
	// UpdateSession edits persisted metadata.
	UpdateSession(ctx context.Context, sessionID string, patch SessionPatch) error
	// CopySession duplicates a conversation.
	CopySession(ctx context.Context, sessionID string) (Session, error)
	// DeleteSession removes a conversation.
	DeleteSession(ctx context.Context, sessionID string) error

	// Models lists selectable models for a session.
	Models(ctx context.Context, sessionID string) ([]ModelGroup, error)
	// SetModel switches the session's model.
	SetModel(ctx context.Context, target Target, provider, modelID, modelName string) error
	// SetThinking switches the reasoning level.
	SetThinking(ctx context.Context, target Target, level string) error
	// SetPermission applies a permission preset.
	SetPermission(ctx context.Context, target Target, preset string) error
	// Agents lists agent presets.
	Agents(ctx context.Context) ([]AgentPreset, error)
	// UseAgent creates a session from an agent preset through the official
	// /api/agents/:id/use route.
	UseAgent(ctx context.Context, agentID, projectID string) (Session, error)
	// CreateAgent adds an agent preset.
	CreateAgent(ctx context.Context, in AgentPatch) (AgentPreset, error)
	// UpdateAgent edits an agent preset; empty fields stay as they are.
	UpdateAgent(ctx context.Context, id string, in AgentPatch) (AgentPreset, error)
	// DeleteAgent removes an agent preset.
	DeleteAgent(ctx context.Context, id string) error

	// Archived lists restorable conversations.
	Archived(ctx context.Context) ([]ArchivedSession, error)
	// ArchiveSession moves a conversation into the desktop archive. It
	// returns the host's leftoverCount (usually 0).
	ArchiveSession(ctx context.Context, sessionID string) (int, error)
	// RestoreArchived puts an archived conversation back in its project.
	RestoreArchived(ctx context.Context, archiveID string) error

	// RevokeDevice forgets this device on the desktop.
	RevokeDevice(ctx context.Context) error
	// Close releases the transport.
	Close() error
}
