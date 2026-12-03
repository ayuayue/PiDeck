//go:build !js && !android && !ios

package orchestration

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"
	"time"
)

// ProjectCheck is a host-supplied definition, never an executable MCP argument.
// Arguments and scope are literal: there is no shell or target interpolation.
type ProjectCheck struct {
	ID             string   `json:"id"`
	Argv           []string `json:"argv"`
	Target         string   `json:"target"`
	Scope          []string `json:"scope"`
	TimeoutSeconds int      `json:"timeoutSeconds"`
	OutputLimit    int      `json:"outputLimit"`
}

type CheckRegistry struct {
	SchemaVersion string          `json:"schemaVersion"`
	Projects      []ProjectChecks `json:"projects"`
}
type ProjectChecks struct {
	Project string         `json:"project"`
	Checks  []ProjectCheck `json:"checks"`
}

func (c ProjectCheck) Validate() error {
	if len(c.ID) == 0 || len(c.ID) > 64 || strings.Trim(c.ID, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-.") != "" {
		return errors.New("check requires an ID of 1-64 letters, digits, _, - or .")
	}
	if c.Target != "local" || c.TimeoutSeconds < 1 || c.TimeoutSeconds > 600 || c.OutputLimit < 1024 || c.OutputLimit > 64<<10 {
		return errors.New("check requires local target, timeout 1-600 seconds and outputLimit 1024-65536 bytes")
	}
	if len(c.Argv) < 1 || len(c.Argv) > 32 || !filepath.IsAbs(c.Argv[0]) {
		return errors.New("check requires 1-32 literal argv items and an absolute executable path")
	}
	total := 0
	for _, arg := range c.Argv {
		if len(arg) > 4096 || strings.ContainsRune(arg, 0) {
			return errors.New("invalid check argument")
		}
		total += len(arg)
	}
	if total > 16<<10 {
		return errors.New("check arguments exceed 16 KiB")
	}
	return ValidateCodePaths(c.Scope)
}

func (c ProjectCheck) Hash() string {
	raw, _ := json.Marshal(c)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func ParseCheckRegistry(raw []byte) (CheckRegistry, error) {
	var registry CheckRegistry
	if len(raw) > 256<<10 {
		return registry, errors.New("project check registry exceeds 256 KiB")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&registry); err != nil {
		return registry, fmt.Errorf("project check registry: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return registry, errors.New("project check registry contains trailing data")
	}
	if registry.SchemaVersion != "project_checks.v1" || len(registry.Projects) > 64 || registry.Projects == nil {
		return registry, errors.New("invalid project_checks.v1 registry")
	}
	projects := make(map[string]bool)
	for _, p := range registry.Projects {
		if !filepath.IsAbs(p.Project) || filepath.Clean(p.Project) != p.Project || projects[p.Project] || len(p.Checks) > 16 || p.Checks == nil {
			return registry, errors.New("invalid or duplicate project in check registry")
		}
		projects[p.Project] = true
		ids := make(map[string]bool)
		for _, c := range p.Checks {
			if err := c.Validate(); err != nil {
				return registry, err
			}
			if ids[c.ID] {
				return registry, errors.New("duplicate project check ID")
			}
			ids[c.ID] = true
		}
	}
	return registry, nil
}

// FreezeChecks selects host definitions in request order and takes independent
// copies before reservation. Registry edits cannot change an admitted run.
func FreezeChecks(ids []string, catalog []ProjectCheck) ([]ProjectCheck, error) {
	if len(ids) > 4 {
		return nil, errors.New("at most four project checks may be selected")
	}
	var checks []ProjectCheck
	seen := make(map[string]bool)
	for _, id := range ids {
		var found *ProjectCheck
		for i := range catalog {
			if catalog[i].ID == id {
				if found != nil {
					return nil, errors.New("ambiguous project check ID")
				}
				found = &catalog[i]
			}
		}
		if found == nil || seen[id] {
			return nil, errors.New("unknown or duplicate project check ID")
		}
		if err := found.Validate(); err != nil {
			return nil, err
		}
		c := *found
		c.Argv = append([]string(nil), c.Argv...)
		c.Scope = append([]string(nil), c.Scope...)
		checks = append(checks, c)
		seen[id] = true
	}
	return checks, nil
}

type CheckApproval struct {
	BindingHash string    `json:"bindingHash"`
	EnvHash     string    `json:"envHash"`
	ApprovedAt  time.Time `json:"approvedAt"`
}

type CheckResult struct {
	CheckID        string    `json:"checkId"`
	DefinitionHash string    `json:"definitionHash"`
	ArtifactID     string    `json:"artifactId"`
	Commit         string    `json:"commit"`
	Tree           string    `json:"tree"`
	ApprovalHash   string    `json:"approvalHash,omitempty"`
	StartedAt      time.Time `json:"startedAt,omitempty"`
	FinishedAt     time.Time `json:"finishedAt"`
	ExitCode       int       `json:"exitCode"`
	Passed         bool      `json:"passed"`
	TimedOut       bool      `json:"timedOut,omitempty"`
	Cancelled      bool      `json:"cancelled,omitempty"`
	Truncated      bool      `json:"truncated,omitempty"`
	Output         string    `json:"output,omitempty"`
	Error          string    `json:"error,omitempty"`
}

func CheckApprovalHash(task Task, workspace, envHash string) string {
	raw, _ := json.Marshal(struct {
		Task, Project, Workspace, Definition, Environment string
		Artifact                                          *CodeArtifact
	}{task.ID, task.Scope.Project, workspace, task.Check.Hash(), envHash, task.InputArtifact})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func ValidateCheckApproval(task Task, workspace string, approval *CheckApproval) error {
	if task.Role != "verify" || task.Check == nil || task.Check.Validate() != nil || task.InputArtifact == nil || workspace == "" || approval == nil || approval.ApprovedAt.IsZero() || len(approval.EnvHash) != 64 || approval.BindingHash != CheckApprovalHash(task, workspace, approval.EnvHash) {
		return errors.New("project check requires candidate-bound human approval")
	}
	return nil
}

func ValidateCheckResult(task Task, result *CheckResult) error {
	if err := ValidateCheckApproval(task, task.Workspace, task.CheckApproval); err != nil {
		return err
	}
	a := task.InputArtifact
	if result == nil || !result.Passed || result.ExitCode != 0 || result.StartedAt.IsZero() || result.FinishedAt.Before(result.StartedAt) || result.TimedOut || result.Cancelled || result.Truncated || result.Error != "" || len(result.Output) > task.Check.OutputLimit || result.CheckID != task.Check.ID || result.DefinitionHash != task.Check.Hash() || result.ArtifactID != a.ID || result.Commit != a.Commit || result.Tree != a.OutputTree || result.ApprovalHash != task.CheckApproval.BindingHash {
		return errors.New("project check missing, failed or bound to different code/definition/approval")
	}
	return nil
}
