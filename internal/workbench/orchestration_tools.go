//go:build !js && !android && !ios

package workbench

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"time"

	"example.com/pideck/internal/orchestration"
	"example.com/pideck/internal/orchstore"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type delegationHost struct {
	app    *app
	mu     sync.Mutex
	engine *orchestration.Engine
	store  *orchstore.Store
	err    error
	closed bool
}

func (h *delegationHost) open() (*orchestration.Engine, *orchstore.Store, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, nil, errors.New("delegation host is closed")
	}
	if h.engine != nil || h.err != nil {
		return h.engine, h.store, h.err
	}
	ctx, cancel := context.WithTimeout(h.app.lifetime, 10*time.Second)
	defer cancel()
	h.store, h.err = orchstore.Open(ctx, filepath.Join(h.app.dataDir, "orchestration", "state.sqlite"))
	if h.err == nil {
		h.engine, h.err = orchestration.New(h.app.lifetime, h.store, delegationExecutor{app: h.app})
		if h.err != nil {
			_ = h.store.Close()
		}
	}
	return h.engine, h.store, h.err
}
func (h *delegationHost) close() {
	h.mu.Lock()
	h.closed = true
	e := h.engine
	h.mu.Unlock()
	if e != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		_ = e.Close(ctx)
	}
}

type delegationAccess struct {
	scope    orchestration.Scope
	defaults orchestration.Selection
	models   []modelInfo
	err      error
}

// Caller, project and dispatch budget are host facts, never model-supplied IDs.
func (a *app) delegationAccess(ctx context.Context, s *session, launch bool) (delegationAccess, error) {
	result := make(chan delegationAccess, 1)
	a.cx.Post(func() { result <- a.delegationAccessOnGraph(ctx, s, launch) })
	select {
	case value := <-result:
		return value, value.err
	case <-ctx.Done():
		return delegationAccess{}, ctx.Err()
	}
}

// delegationAccessOnGraph reads session, trust and model state, so it runs on
// the graph thread; delegationAccess carries it there for MCP callers.
func (a *app) delegationAccessOnGraph(ctx context.Context, s *session, launch bool) delegationAccess {
	access := delegationAccess{}
	if err := ctx.Err(); err != nil {
		access.err = err
		return access
	}
	if s == nil {
		access.err = errors.New("delegation requires a parent session")
		return access
	}
	ws := a.workspaceFor(s.Target, s.WS)
	if a.byID[s.ID] != s || s.deleting || s.Target.remote() || s.orchestrationID != "" || ws == nil || !a.projectTrusted(ws) {
		access.err = errors.New("delegation requires a trusted local parent session")
	} else {
		access.scope = orchestration.Scope{Owner: s.ID, Project: ws.Path}
		if launch {
			for _, t := range s.turns.GetUntracked() {
				if t.running() {
					access.scope.Grant = t.ID
					access.scope.Deadline = t.Start.Add(time.Hour)
					break
				}
			}
			if access.scope.Grant == "" {
				access.err = errors.New("dispatch requires an active parent turn")
			}
		}
		access.defaults = a.delegationDefaults()
		if cached := a.modelOptions[ws.Path]; cached != nil {
			access.models = append([]modelInfo(nil), cached.models...)
		}
	}
	return access
}

func (a *app) delegationDefaults() orchestration.Selection {
	return orchestration.Selection{Backend: "pi", Provider: a.defaultModel.Provider, Model: a.defaultModel.ID, Thinking: a.defaultThinking}
}

type delegationID struct {
	ID string `json:"id" jsonschema:"Delegation task ID returned by orchestration_delegate"`
}
type delegationWait struct {
	ID      string `json:"id"`
	Seconds int    `json:"seconds,omitempty" jsonschema:"Wait at most 1-60 seconds; waiting does not cancel the task"`
}
type delegationPreset struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}
type delegationCatalog struct {
	Backends           []string                     `json:"backends"`
	Instances          []delegationPreset           `json:"acpInstances"`
	Native             []delegationPreset           `json:"nativeInstances"`
	Models             []modelInfo                  `json:"cachedPiModels"`
	Profiles           []orchestration.Profile      `json:"profiles"`
	Limits             string                       `json:"limits"`
	Templates          []string                     `json:"workflowTemplates"`
	Checks             []orchestration.ProjectCheck `json:"projectChecks"`
	CheckRegistryError string                       `json:"checkRegistryError,omitempty"`
}
type delegationProfileInput struct {
	ID        string                  `json:"id"`
	Revision  int64                   `json:"revision"`
	Purpose   string                  `json:"purpose,omitempty"`
	Selection orchestration.Selection `json:"selection"`
}

func (a *app) orchestrationServer(s *session) *mcp.Server {
	server := mcp.NewServer(&mcp.Implementation{Name: "pideck-orchestration", Version: "1.0.0"}, nil)
	access := func(ctx context.Context, launch bool) (delegationAccess, *orchestration.Engine, *orchstore.Store, error) {
		scope, err := a.delegationAccess(ctx, s, launch)
		if err != nil {
			return scope, nil, nil, err
		}
		engine, store, err := a.orchestration.open()
		return scope, engine, store, err
	}
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_capabilities", Description: "List saved project execution profiles, native and ACP agent instances, and cached pi models. Requires a clean Git project. Workers use independent sessions and retained Git worktrees."}, func(ctx context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, delegationCatalog, error) {
		scope, _, store, err := access(ctx, false)
		if err != nil {
			return nil, delegationCatalog{}, err
		}
		profiles, err := store.Profiles(ctx, scope.scope.Project)
		if err != nil {
			return nil, delegationCatalog{}, err
		}
		native := nativeCodexPreset()
		catalog := delegationCatalog{
			Templates: []string{"parallel_review", "sequential_review", "implement_review"},
			Backends:  []string{"pi", "native", "acp"},
			Native:    []delegationPreset{{ID: native.ID, Name: native.Name}},
			Models:    scope.models,
			Profiles:  profiles,
			Limits:    "4 active or unresolved tasks globally; 2 per project; 32 tasks per parent turn; max 60 minutes per grant. No automatic retries, merge, deletion, recursive delegation, or remote targets. External workers must expose their effective model.",
		}
		catalog.Checks, err = a.projectChecks(scope.scope.Project)
		if err != nil {
			catalog.CheckRegistryError = err.Error()
		}
		for _, p := range readACPPresetList(a.acpDir()) {
			catalog.Instances = append(catalog.Instances, delegationPreset{ID: p.ID, Name: p.Name})
		}
		return nil, catalog, nil
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_delegate", Description: "Dispatch ONE independent pi RPC, native or ACP worker. Use a stable requestId for idempotent retries. selection overrides profile, which overrides project defaults. selection.useBackendDefault=true clears inherited model and parameters. For native and ACP, use the corresponding backend and instance from orchestration_capabilities. Applies and confirms configuration before the first prompt. Returns a task receipt. Output stays in a retained detached worktree."}, func(ctx context.Context, _ *mcp.CallToolRequest, in orchestration.Request) (*mcp.CallToolResult, orchestration.Task, error) {
		scope, engine, store, err := access(ctx, true)
		if err != nil {
			return nil, orchestration.Task{}, err
		}
		profiles, err := store.Profiles(ctx, scope.scope.Project)
		if err != nil {
			return nil, orchestration.Task{}, err
		}
		task, err := engine.Delegate(ctx, scope.scope, in, profiles, scope.defaults)
		return nil, task, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_status", Description: "Read a task owned by this parent session, including requested/resolved/effective model, output, retained worktree and observed process stop. Reading never starts or resumes a provider."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationID) (*mcp.CallToolResult, orchestration.Task, error) {
		scope, engine, _, err := access(ctx, false)
		if err != nil {
			return nil, orchestration.Task{}, err
		}
		task, err := engine.Status(ctx, scope.scope.Owner, in.ID)
		return nil, task, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_wait", Description: "Wait briefly for terminal output. Timeout returns current state without cancelling the worker. outcome_unknown requires investigation, not an automatic retry."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationWait) (*mcp.CallToolResult, orchestration.Task, error) {
		scope, engine, _, err := access(ctx, false)
		if err != nil {
			return nil, orchestration.Task{}, err
		}
		seconds := in.Seconds
		if seconds == 0 {
			seconds = 30
		}
		if seconds < 1 || seconds > 60 {
			return nil, orchestration.Task{}, errors.New("seconds must be between 1 and 60")
		}
		wait, cancel := context.WithTimeout(ctx, time.Duration(seconds)*time.Second)
		defer cancel()
		task, err := engine.Wait(wait, scope.scope.Owner, in.ID)
		if errors.Is(err, context.DeadlineExceeded) && ctx.Err() == nil {
			return nil, task, nil
		}
		return nil, task, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_cancel", Description: "Persist cancellation intent for a task owned by this session. Stopping is not proof of exit; query/wait for the final observed state. No retry or worktree deletion is performed."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationID) (*mcp.CallToolResult, orchestration.Task, error) {
		scope, engine, _, err := access(ctx, false)
		if err != nil {
			return nil, orchestration.Task{}, err
		}
		task, err := engine.Cancel(ctx, scope.scope.Owner, in.ID)
		return nil, task, err
	})
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_profile_save", Description: "Save a non-secret execution profile in this trusted project. revision=0 creates; updates require the current revision. Changing a profile affects future dispatches only. Backend account/credentials come from existing ACP presets or pi provider configuration, never this tool."}, func(ctx context.Context, _ *mcp.CallToolRequest, in delegationProfileInput) (*mcp.CallToolResult, orchestration.Profile, error) {
		scope, _, store, err := access(ctx, true)
		if err != nil {
			return nil, orchestration.Profile{}, err
		}
		profile, err := store.SaveProfile(ctx, orchestration.Profile{ID: in.ID, Revision: in.Revision, Project: scope.scope.Project, Purpose: in.Purpose, Selection: in.Selection})
		return nil, profile, err
	})
	a.addWorkflowTools(server, access)
	return server
}
