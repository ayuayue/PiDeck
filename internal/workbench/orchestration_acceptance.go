//go:build !js && !android && !ios

package workbench

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"example.com/pideck/internal/apptext"
	"example.com/pideck/internal/orchestration"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type acceptanceRequest struct {
	ID        string `json:"id"`
	RequestID string `json:"requestId"`
}

func prepareAcceptance(ctx context.Context, status orchestration.WorkflowStatus) (orchestration.AcceptanceProposal, string, error) {
	var proposal orchestration.AcceptanceProposal
	writer, err := orchestration.AcceptanceCandidate(status)
	if err != nil {
		return proposal, "", err
	}
	if delegationTaskID("delegate-"+status.Run.ID) != status.Run.ID {
		return proposal, "", errors.New("invalid workflow identity")
	}
	artifact := writer.Artifact
	git := candidateGit{project: status.Run.Scope.Project}
	run := func(args ...string) (string, error) {
		return git.run(ctx, append([]string{"--no-optional-locks", "--no-replace-objects"}, args...)...)
	}
	root, err := run("rev-parse", "--show-toplevel")
	if err != nil {
		return proposal, "", err
	}
	if !samePath(strings.TrimSpace(root), status.Run.Scope.Project) {
		return proposal, "", errors.New("acceptance requires the registered Git root")
	}
	headRef, err := run("symbolic-ref", "-q", "HEAD")
	if err != nil {
		return proposal, "", errors.New("acceptance requires an attached branch")
	}
	head, err := run("rev-parse", "--verify", "HEAD^{commit}")
	if err != nil {
		return proposal, "", err
	}
	if strings.TrimSpace(head) != artifact.InputCommit {
		return proposal, "", errors.New("target HEAD changed; review a new workflow from the current base")
	}
	dirty, err := run("status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none")
	if err != nil {
		return proposal, "", err
	}
	if dirty != "" {
		return proposal, "", errors.New("acceptance requires a clean target checkout")
	}
	retained, err := run("rev-parse", "--verify", "refs/pideck/orchestration/"+writer.ID)
	if err != nil || strings.TrimSpace(retained) != artifact.Commit {
		return proposal, "", errors.New("retained candidate changed or is unavailable")
	}
	parents, err := run("rev-list", "--parents", "-n", "1", artifact.Commit)
	if err != nil || strings.TrimSpace(parents) != artifact.Commit+" "+artifact.InputCommit {
		return proposal, "", errors.New("candidate parent mismatch")
	}
	for _, pair := range [][2]string{{artifact.Commit, artifact.OutputTree}, {artifact.InputCommit, artifact.InputTree}} {
		tree, err := run("rev-parse", "--verify", pair[0]+"^{tree}")
		if err != nil || strings.TrimSpace(tree) != pair[1] {
			return proposal, "", errors.New("candidate tree mismatch")
		}
	}
	paths, err := run("diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", artifact.InputCommit, artifact.Commit, "--")
	if err != nil {
		return proposal, "", err
	}
	var changed []string
	for _, path := range strings.Split(paths, "\x00") {
		if path != "" {
			changed = append(changed, path)
		}
	}
	actual, _ := json.Marshal(changed)
	expected, _ := json.Marshal(artifact.Paths)
	if string(actual) != string(expected) {
		return proposal, "", errors.New("candidate changed-path evidence mismatch")
	}
	target := orchestration.AcceptanceRef(status.Run.ID)
	existing, err := run("for-each-ref", "--format=%(refname)", target)
	if err != nil {
		return proposal, "", err
	}
	if strings.TrimSpace(existing) != "" {
		return proposal, "", errors.New("acceptance branch already exists; it will never be overwritten")
	}
	diff, err := run("diff", "--no-color", "--no-ext-diff", "--no-textconv", "--binary", "--full-index", "--no-renames", artifact.InputCommit, artifact.Commit, "--")
	if err != nil {
		return proposal, "", err
	}
	if len(diff) > 64<<10 || !utf8.ValidString(diff) {
		return proposal, "", errors.New("acceptance diff exceeds 64 KiB or is not valid UTF-8; review and integrate manually")
	}
	sum := sha256.Sum256([]byte(diff))
	proposal = orchestration.AcceptanceProposal{Artifact: *artifact, TargetRef: target, HeadRef: strings.TrimSpace(headRef), HeadCommit: strings.TrimSpace(head), DiffHash: hex.EncodeToString(sum[:])}
	return proposal, diff, nil
}

// Ref creation is the only Git mutation. The transaction verifies the frozen
// branch tip, and create refuses existing refs, including ones from a race.
func publishAcceptance(ctx context.Context, status orchestration.WorkflowStatus, intent orchestration.Acceptance) error {
	if intent.SchemaVersion != "acceptance.v1" || intent.ApprovedAt.IsZero() || intent.ApprovedBy != status.Run.Scope.Owner || intent.BindingHash != orchestration.AcceptanceHash(status.Run.Scope.Owner, status.Run.ID, status.Run.Scope.Project, intent.RequestID, intent.Proposal) {
		return errors.New("invalid acceptance approval")
	}
	proposal, _, err := prepareAcceptance(ctx, status)
	if err != nil {
		return err
	}
	if orchestration.AcceptanceHash(status.Run.Scope.Owner, status.Run.ID, status.Run.Scope.Project, intent.RequestID, proposal) != intent.BindingHash {
		return errors.New("acceptance inputs changed after approval")
	}
	git := candidateGit{project: status.Run.Scope.Project}
	input := fmt.Sprintf("start\nverify %s %s\nverify refs/pideck/orchestration/%s %s\ncreate %s %s\nprepare\ncommit\n", proposal.HeadRef, proposal.HeadCommit, proposal.Artifact.TaskID, proposal.Artifact.Commit, proposal.TargetRef, proposal.Artifact.Commit)
	_, err = git.runInput(ctx, input, "update-ref", "--stdin")
	return err
}

// Reconciliation only reads Git. It may complete a receipt after a crash, but
// never recreates a missing ref under an old approval.
func reconcileAcceptance(ctx context.Context, status orchestration.WorkflowStatus, engine *orchestration.Engine) (orchestration.Acceptance, error) {
	intent := status.Run.Acceptance
	if intent.State == "published" {
		return *intent, nil
	}
	actual, err := (candidateGit{project: status.Run.Scope.Project}).run(ctx, "show-ref", "--verify", "--hash", intent.Proposal.TargetRef)
	if err != nil || strings.TrimSpace(actual) != intent.Proposal.Artifact.Commit {
		return *intent, nil
	}
	return engine.FinishAcceptance(ctx, status.Run.Scope.Owner, status.Run.ID, intent.BindingHash)
}

func (a *app) approveAcceptance(ctx context.Context, status orchestration.WorkflowStatus, proposal orchestration.AcceptanceProposal, diff string) error {
	answer := make(chan bool, 1)
	authorize := apptext.T("接纳到新分支")
	coverage := []string{"Built-in: git diff --check; only the selected project checks below were run"}
	for _, task := range status.Tasks {
		if task.Role == "verify" {
			scope, _ := json.Marshal(task.Check.Scope)
			coverage = append(coverage, "Project check: "+task.Check.ID+" / "+task.Check.Hash()+" / scope: "+string(scope))
		}
		if task.Role == "review" {
			coverage = append(coverage, "Review: "+task.ID+" / "+task.Review.Verdict)
		}
	}
	message := apptext.T("仅创建指向已审查候选的新分支；不切换分支、不修改工作区、不合并或推送。隔离工作区不证明脱离的后代进程已停止。批准只对下列候选、差异与目标状态生效。")
	ask := &extensionAsk{ID: "acceptance-" + status.Run.ID, Method: "select", Title: apptext.T("接纳编码候选"), Message: message + fmt.Sprintf("\n\nProject: %s\nTarget: %s\nCurrent branch: %s\nBase: %s\nArtifact: %s\nCommit: %s\nTree: %s\nDiff SHA-256: %s\n%s\n\n%s", status.Run.Scope.Project, proposal.TargetRef, proposal.HeadRef, proposal.HeadCommit, proposal.Artifact.ID, proposal.Artifact.Commit, proposal.Artifact.OutputTree, proposal.DiffHash, strings.Join(coverage, "\n"), diff), Options: []string{authorize, apptext.T("拒绝")}, ACPReply: func(value string) {
		select {
		case answer <- value == authorize:
		default:
		}
	}}
	var parent *session
	a.cx.Post(func() {
		parent = a.byID[status.Run.Scope.Owner]
		if ctx.Err() != nil || parent == nil || a.delegationAccessOnGraph(ctx, parent, false).err != nil {
			answer <- false
			return
		}
		a.enqueueAsk(parent, ask)
	})
	defer a.cx.Post(func() {
		if parent != nil {
			a.dropAsk(parent, ask)
		}
	})
	select {
	case yes := <-answer:
		if !yes {
			return errors.New("acceptance approval denied or unavailable")
		}
	case <-ctx.Done():
		return ctx.Err()
	}
	_, err := a.delegationAccess(ctx, parent, false)
	return err
}

func (a *app) addAcceptanceTool(server *mcp.Server, access orchestrationAccess) {
	mcp.AddTool(server, &mcp.Tool{Name: "orchestration_workflow_accept", Description: "Request separate human approval to publish a completed implement_review candidate to a new pideck/accepted/<workflowID> branch. Requires successful candidate-bound checks and approving review.v1, unchanged base and clean checkout. Displays the full diff (up to 64 KiB) and check coverage. Never modifies checkout/index, existing branches, merges or pushes. Stable requestId is required; after durable intent retries only reconcile a matching existing ref and never repeat publication. Unknown outcomes require investigation."}, func(ctx context.Context, _ *mcp.CallToolRequest, in acceptanceRequest) (*mcp.CallToolResult, orchestration.Acceptance, error) {
		scope, engine, _, err := access(ctx, true)
		if err != nil {
			return nil, orchestration.Acceptance{}, err
		}
		if strings.TrimSpace(in.RequestID) == "" || len(in.RequestID) > 128 {
			return nil, orchestration.Acceptance{}, errors.New("acceptance requestId must contain 1-128 bytes")
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		defer cancel()
		status, err := engine.WorkflowStatus(ctx, scope.scope.Owner, in.ID)
		if err != nil {
			return nil, orchestration.Acceptance{}, err
		}
		if status.Run.Scope.Project != scope.scope.Project {
			return nil, orchestration.Acceptance{}, orchestration.ErrNotFound
		}
		if old := status.Run.Acceptance; old != nil {
			if old.RequestID != in.RequestID {
				return nil, orchestration.Acceptance{}, orchestration.ErrConflict
			}
			receipt, err := reconcileAcceptance(ctx, status, engine)
			return nil, receipt, err
		}
		proposal, diff, err := prepareAcceptance(ctx, status)
		if err != nil {
			return nil, orchestration.Acceptance{}, err
		}
		if err = a.approveAcceptance(ctx, status, proposal, diff); err != nil {
			return nil, orchestration.Acceptance{}, err
		}
		intent, created, err := engine.BeginAcceptance(ctx, scope.scope.Owner, in.ID, in.RequestID, status.Run.Revision, proposal)
		if err != nil {
			return nil, intent, err
		}
		if !created {
			return nil, intent, nil
		}
		if err = publishAcceptance(ctx, status, intent); err != nil {
			return nil, intent, err
		}
		// Use a short independent context for the receipt if the caller leaves
		// after Git committed. Failure leaves the durable unknown intent intact.
		receiptCtx, receiptCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer receiptCancel()
		receipt, err := engine.FinishAcceptance(receiptCtx, scope.scope.Owner, in.ID, intent.BindingHash)
		return nil, receipt, err
	})
}
