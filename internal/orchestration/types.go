//go:build !js && !android && !ios

// Package orchestration owns delegated work independently of the UI and agent protocols.
package orchestration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	ErrNotFound = errors.New("delegation not found")
	ErrConflict = errors.New("delegation revision or request conflict")
	ErrBudget   = errors.New("delegation budget exhausted")
)

type State string

const (
	Queued      State = "queued"
	Configuring State = "configuring"
	Running     State = "running"
	Stopping    State = "stopping"
	Completed   State = "completed"
	Failed      State = "failed"
	Cancelled   State = "cancelled"
	Unknown     State = "outcome_unknown"
)

func (s State) Terminal() bool {
	return s == Completed || s == Failed || s == Cancelled || s == Unknown || s == Blocked
}

// Selection uses backend-native model/option identifiers. Empty values inherit
// a profile, never the caller's model or mutable global UI preferences.
type Selection struct {
	Backend           string            `json:"backend,omitempty"`
	UseBackendDefault bool              `json:"useBackendDefault,omitempty"`
	Instance          string            `json:"instance,omitempty"`
	Provider          string            `json:"provider,omitempty"`
	Model             string            `json:"model,omitempty"`
	Thinking          string            `json:"thinking,omitempty"`
	Options           map[string]string `json:"options,omitempty"`
}
type Profile struct {
	ID        string    `json:"id"`
	Revision  int64     `json:"revision"`
	Project   string    `json:"project"`
	Purpose   string    `json:"purpose,omitempty"`
	Selection Selection `json:"selection"`
}
type Request struct {
	RequestID      string    `json:"requestId"`
	Prompt         string    `json:"prompt"`
	Profile        string    `json:"profile,omitempty"`
	Selection      Selection `json:"selection"`
	TimeoutSeconds int       `json:"timeoutSeconds,omitempty"`
}

// Scope is supplied by the authenticated host, not by tool arguments.
type Scope struct {
	Owner    string    `json:"owner"`
	Grant    string    `json:"grant"`
	Project  string    `json:"project"`
	Deadline time.Time `json:"deadline"`
}
type Configuration struct {
	Requested Request    `json:"requested"`
	Profile   *Profile   `json:"profile,omitempty"`
	Resolved  Selection  `json:"resolved"`
	Effective *Selection `json:"effective,omitempty"`
	Confirmed bool       `json:"confirmed"`
}
type Task struct {
	ID            string         `json:"id"`
	Revision      int64          `json:"revision"`
	Scope         Scope          `json:"scope"`
	Hash          string         `json:"requestHash"`
	State         State          `json:"state"`
	Configuration Configuration  `json:"configuration"`
	WorkflowID    string         `json:"workflowId,omitempty"`
	InputCommit   string         `json:"inputCommit,omitempty"`
	Reports       []TaskReport   `json:"reports,omitempty"`
	Role          string         `json:"role,omitempty"`
	CodePaths     []string       `json:"codePaths,omitempty"`
	InputArtifact *CodeArtifact  `json:"inputArtifact,omitempty"`
	Artifact      *CodeArtifact  `json:"artifact,omitempty"`
	Verification  *Verification  `json:"verification,omitempty"`
	Review        *ReviewResult  `json:"review,omitempty"`
	Check         *ProjectCheck  `json:"check,omitempty"`
	CheckApproval *CheckApproval `json:"checkApproval,omitempty"`
	CheckResult   *CheckResult   `json:"checkResult,omitempty"`
	CreatedAt     time.Time      `json:"createdAt"`
	UpdatedAt     time.Time      `json:"updatedAt"`
	Deadline      time.Time      `json:"deadline"`
	SessionID     string         `json:"sessionId,omitempty"`
	Workspace     string         `json:"workspace,omitempty"`
	BaseCommit    string         `json:"baseCommit,omitempty"`
	Output        string         `json:"output,omitempty"`
	Error         string         `json:"error,omitempty"`
	// Stopped describes the owned process. It does not certify escaped
	// descendants, a sandbox boundary, or acceptance of generated code.
	Stopped bool `json:"processStopped"`
}
type Result struct {
	Output       string
	Error        string
	Stopped      bool
	Artifact     *CodeArtifact
	Verification *Verification
	CheckResult  *CheckResult
}

// Preparation journals execution identity before process creation. Effective
// is supplied only after backend confirmation, immediately before the prompt.
type Preparation struct {
	SessionID     string
	Workspace     string
	BaseCommit    string
	Effective     *Selection
	CheckApproval *CheckApproval
}

// Executor must await durable preparation before starting a backend, and await
// durable configuration before its first prompt. It stops execution on return.
type Executor interface {
	Execute(context.Context, Task, func(Preparation) error) Result
}
type Store interface {
	Create(context.Context, Task, int, int) (Task, bool, error)
	Get(context.Context, string, string) (Task, error)
	Save(context.Context, Task) error
	Recover(context.Context) error
	Close() error
}

func Resolve(scope Scope, request Request, profiles []Profile, defaults Selection) (Configuration, error) {
	if scope.Owner == "" || scope.Grant == "" || scope.Project == "" || scope.Deadline.IsZero() {
		return Configuration{}, errors.New("invalid delegation scope")
	}
	if len(request.RequestID) == 0 || len(request.RequestID) > 128 || strings.TrimSpace(request.Prompt) == "" || len(request.Prompt) > 64<<10 {
		return Configuration{}, errors.New("requestId and a prompt of at most 64 KiB are required")
	}
	if request.TimeoutSeconds < 0 || request.TimeoutSeconds > 3600 {
		return Configuration{}, errors.New("timeout must be between 0 and 3600 seconds")
	}
	c := Configuration{Requested: request, Resolved: defaults}
	if request.Profile != "" {
		for _, p := range profiles {
			if p.ID == request.Profile && p.Project == scope.Project {
				copy := p
				c.Profile = &copy
				c.Resolved = overlay(c.Resolved, p.Selection)
				break
			}
		}
		if c.Profile == nil {
			return c, errors.New("execution profile not found in this project")
		}
	}
	c.Resolved = overlay(c.Resolved, request.Selection)
	if c.Resolved.Backend == "" {
		c.Resolved.Backend = "pi"
	}
	if c.Resolved.Backend != "pi" && c.Resolved.Backend != "acp" && c.Resolved.Backend != "native" {
		return c, errors.New("unsupported delegation backend")
	}
	if c.Resolved.Backend == "acp" && c.Resolved.Instance == "" {
		return c, errors.New("ACP preset instance is required")
	}
	if c.Resolved.Backend == "native" && (c.Resolved.Instance == "" || c.Resolved.Provider != "" || len(c.Resolved.Options) != 0) {
		return c, errors.New("native delegation requires a native agent instance and accepts model and thinking only")
	}
	if c.Resolved.Backend == "acp" && c.Resolved.Provider != "" {
		return c, errors.New("ACP models use native model IDs, not pi providers")
	}
	if c.Resolved.Backend == "pi" && c.Resolved.Instance != "" {
		return c, errors.New("pi delegation selects configured provider IDs, not ACP preset instances")
	}
	if c.Resolved.Backend == "pi" && ((c.Resolved.Provider == "") != (c.Resolved.Model == "")) {
		return c, errors.New("pi model and provider must be selected together")
	}
	if c.Resolved.Backend == "pi" && len(c.Resolved.Options) != 0 {
		return c, errors.New("pi delegation supports model and thinking, not ACP config options")
	}
	for _, selection := range []Selection{request.Selection, c.Resolved} {
		if selection.UseBackendDefault && (selection.Provider != "" || selection.Model != "" || selection.Thinking != "" || len(selection.Options) != 0) {
			return c, errors.New("useBackendDefault cannot be combined with explicit model parameters")
		}
		if len(selection.Backend) > 16 || len(selection.Instance) > 128 || len(selection.Provider) > 256 || len(selection.Model) > 512 || len(selection.Thinking) > 128 {
			return c, errors.New("execution configuration identifier is too long")
		}
	}
	if len(c.Resolved.Options) > 16 {
		return c, errors.New("too many model options")
	}
	for k, v := range c.Resolved.Options {
		if len(k) > 128 || len(v) > 512 || k == "" {
			return c, fmt.Errorf("invalid model option %q", k)
		}
	}
	// Detach every map and pointer from caller/profile-owned memory.
	raw, err := json.Marshal(c)
	if err == nil {
		err = json.Unmarshal(raw, &c)
	}
	return c, err
}
func overlay(base, over Selection) Selection {
	if over.Backend != "" && over.Backend != base.Backend {
		base = Selection{Backend: over.Backend}
	}
	if over.Instance != "" && over.Instance != base.Instance {
		base = Selection{Backend: base.Backend, Instance: over.Instance}
	}
	if over.Backend != "" {
		base.Backend = over.Backend
	}
	if over.Instance != "" {
		base.Instance = over.Instance
	}
	if over.UseBackendDefault {
		base = Selection{Backend: base.Backend, Instance: base.Instance, UseBackendDefault: true}
	} else if over.Provider != "" || over.Model != "" || over.Thinking != "" || len(over.Options) != 0 {
		base.UseBackendDefault = false
	}
	if over.Provider != "" {
		base.Provider = over.Provider
	}
	if over.Model != "" {
		base.Model = over.Model
	}
	if over.Thinking != "" {
		base.Thinking = over.Thinking
	}
	opts := map[string]string{}
	for k, v := range base.Options {
		opts[k] = v
	}
	for k, v := range over.Options {
		opts[k] = v
	}
	base.Options = opts
	return base
}
func RequestHash(scope Scope, c Configuration) string {
	raw, _ := json.Marshal(struct {
		Owner, Grant, Project string
		Request               Request
	}{scope.Owner, scope.Grant, scope.Project, c.Requested})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
