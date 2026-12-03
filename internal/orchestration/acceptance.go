//go:build !js && !android && !ios

package orchestration

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// Acceptance records authorization to publish a new branch, never to merge it.
// An intent starts unknown so a crash cannot be mistaken for a failed Git write.
type Acceptance struct {
	SchemaVersion string             `json:"schemaVersion"`
	RequestID     string             `json:"requestId"`
	Proposal      AcceptanceProposal `json:"proposal"`
	BindingHash   string             `json:"bindingHash"`
	State         string             `json:"state"`
	ApprovedBy    string             `json:"approvedBy"`
	ApprovedAt    time.Time          `json:"approvedAt"`
	PublishedAt   time.Time          `json:"publishedAt,omitempty"`
	Error         string             `json:"error,omitempty"`
}

type AcceptanceProposal struct {
	Artifact   CodeArtifact `json:"artifact"`
	TargetRef  string       `json:"targetRef"`
	HeadRef    string       `json:"headRef"`
	HeadCommit string       `json:"headCommit"`
	DiffHash   string       `json:"diffHash"`
}

func AcceptanceRef(id string) string { return "refs/heads/pideck/accepted/" + id }

// AcceptanceCandidate rechecks durable evidence; process success alone is not
// enough, including for historical runs completed before structured reviews.
func AcceptanceCandidate(status WorkflowStatus) (Task, error) {
	bad := errors.New("acceptance requires a completed code workflow with candidate-bound checks and approving reviews")
	if status.Run.Template != "implement_review" || status.Run.State != Completed || len(status.Tasks) != len(status.Run.Nodes) {
		return Task{}, bad
	}
	var writer Task
	writers, reviews, summaries := 0, 0, 0
	seen := map[string]bool{}
	for _, task := range status.Tasks {
		if task.WorkflowID != status.Run.ID || task.Scope.Owner != status.Run.Scope.Owner || task.Scope.Project != status.Run.Scope.Project || task.State != Completed || !task.Stopped || task.Error != "" || seen[task.ID] {
			return Task{}, bad
		}
		seen[task.ID] = true
		if task.Role == "implement" {
			writers++
			writer = task
		}
	}
	for _, node := range status.Run.Nodes {
		if !seen[node.TaskID] {
			return Task{}, bad
		}
		delete(seen, node.TaskID)
	}
	if writers != 1 || writer.BaseCommit != status.Run.BaseCommit || ValidateArtifact(writer, writer.Artifact) != nil {
		return Task{}, bad
	}
	artifact := writer.Artifact
	for _, task := range status.Tasks {
		if task.Role == "implement" {
			continue
		}
		if task.InputArtifact == nil || !sameAcceptanceJSON(task.InputArtifact, artifact) || ValidateVerification(artifact, task.Verification) != nil {
			return Task{}, bad
		}
		switch task.Role {
		case "verify":
			if ValidateCheckResult(task, task.CheckResult) != nil {
				return Task{}, bad
			}
		case "review":
			reviews++
			raw, _ := json.Marshal(task.Review)
			if _, err := ParseReview(string(raw), artifact); err != nil {
				return Task{}, bad
			}
		case "summary":
			summaries++
		default:
			return Task{}, bad
		}
	}
	if reviews == 0 || summaries != 1 {
		return Task{}, bad
	}
	return writer, nil
}

func sameAcceptanceJSON(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

func AcceptanceHash(owner, run, project, request string, proposal AcceptanceProposal) string {
	raw, _ := json.Marshal([]any{"acceptance.v1", owner, run, project, request, proposal})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// BeginAcceptance is called only after the host's human approval. It commits
// the intent before Git and gives exactly one caller permission to create a ref.
func (e *Engine) BeginAcceptance(ctx context.Context, owner, id, request string, revision int64, proposal AcceptanceProposal) (Acceptance, bool, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	status, err := e.workflowSnapshot(ctx, owner, id, false)
	if err != nil {
		return Acceptance{}, false, err
	}
	if e.closed || e.fault != nil || e.lifetime.Err() != nil {
		return Acceptance{}, false, errors.New("orchestration is unavailable")
	}
	if strings.TrimSpace(request) == "" || len(request) > 128 {
		return Acceptance{}, false, errors.New("acceptance requestId must contain 1-128 bytes")
	}
	hash := AcceptanceHash(owner, id, status.Run.Scope.Project, request, proposal)
	if old := status.Run.Acceptance; old != nil {
		if old.RequestID != request || old.BindingHash != hash {
			return Acceptance{}, false, ErrConflict
		}
		return *old, false, nil
	}
	writer, err := AcceptanceCandidate(status)
	if err != nil {
		return Acceptance{}, false, err
	}
	decoded, hexErr := hex.DecodeString(id)
	diff, diffErr := hex.DecodeString(proposal.DiffHash)
	if revision != status.Run.Revision || hexErr != nil || len(decoded) != 16 || diffErr != nil || len(diff) != 32 || proposal.TargetRef != AcceptanceRef(id) || proposal.HeadCommit != status.Run.BaseCommit || !strings.HasPrefix(proposal.HeadRef, "refs/heads/") || !sameAcceptanceJSON(&proposal.Artifact, writer.Artifact) {
		return Acceptance{}, false, ErrConflict
	}
	intent := Acceptance{SchemaVersion: "acceptance.v1", RequestID: request, Proposal: proposal, BindingHash: hash, State: "outcome_unknown", ApprovedBy: owner, ApprovedAt: time.Now().UTC(), Error: "approved publication has no durable receipt; never replay automatically"}
	status.Run.Acceptance = &intent
	if err := e.saveWorkflow(ctx, status.Run); err != nil {
		return Acceptance{}, false, err
	}
	return intent, true, nil
}

func (e *Engine) FinishAcceptance(ctx context.Context, owner, id, hash string) (Acceptance, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	status, err := e.workflowSnapshot(ctx, owner, id, false)
	if err != nil {
		return Acceptance{}, err
	}
	intent := status.Run.Acceptance
	if intent == nil || intent.BindingHash != hash || intent.SchemaVersion != "acceptance.v1" {
		return Acceptance{}, ErrConflict
	}
	if intent.State == "published" {
		return *intent, nil
	}
	intent.State, intent.Error, intent.PublishedAt = "published", "", time.Now().UTC()
	if err := e.saveWorkflow(ctx, status.Run); err != nil {
		return Acceptance{}, err
	}
	return *intent, nil
}
