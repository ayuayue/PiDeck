//go:build !js && !android && !ios

package workbench

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"example.com/pideck/internal/orchestration"
)

// Limited output is rejected, never silently truncated into a Git object ID or
// file list. Git work happens off the graph and never uses a shell.
type candidateOutput struct {
	bytes.Buffer
	limit int
}

func (b *candidateOutput) Write(p []byte) (int, error) {
	if len(p) > b.limit-b.Len() {
		return 0, errors.New("candidate Git output exceeds limit")
	}
	return b.Buffer.Write(p)
}

type candidateGit struct{ project, workspace, index string }

func (g candidateGit) run(ctx context.Context, args ...string) (string, error) {
	return g.runInput(ctx, "", args...)
}

func (g candidateGit) runInput(ctx context.Context, input string, args ...string) (string, error) {
	commandCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cwd := g.project
	if len(args) > 0 && strings.HasPrefix(args[0], "--git-dir=") {
		cwd = g.workspace
	}
	cmd := gitCommand(commandCtx, target{}, cwd, args...)
	cmd.Stdin = strings.NewReader(input)
	// A private index must never inherit an unrelated caller's Git repository.
	var env []string
	for _, v := range cmd.Env {
		key, _, _ := strings.Cut(v, "=")
		if strings.HasPrefix(key, "GIT_") && key != "GIT_TERMINAL_PROMPT" && key != "GIT_PAGER" && key != "GIT_EDITOR" {
			continue
		}
		env = append(env, v)
	}
	cmd.Env = append(env, "GIT_AUTHOR_NAME=PiDeck Orchestration", "GIT_AUTHOR_EMAIL=orchestration@example.invalid", "GIT_COMMITTER_NAME=PiDeck Orchestration", "GIT_COMMITTER_EMAIL=orchestration@example.invalid")
	if g.index != "" {
		cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+g.index)
	}
	out := &candidateOutput{limit: 2 << 20}
	diagnostic := &ringBuffer{limit: 4096}
	cmd.Stdout = out
	cmd.Stderr = diagnostic
	if err := cmd.Run(); err != nil {
		return out.String(), fmt.Errorf("candidate git: %w: %.1000s", err, diagnostic.String())
	}
	return out.String(), nil
}
func (g candidateGit) inTree(ctx context.Context, args ...string) (string, error) {
	common, err := g.run(ctx, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil {
		return "", err
	}
	common = strings.TrimSpace(common)
	all := []string{"--git-dir=" + common, "--work-tree=" + g.workspace, "-c", "core.bare=false"}
	return g.run(ctx, append(all, args...)...)
}

func captureDelegationCandidate(ctx context.Context, dataDir string, task orchestration.Task, workspace, base string) (*orchestration.CodeArtifact, error) {
	if delegationTaskID("delegate-"+task.ID) != task.ID || !orchestration.GitObjectID(base) {
		return nil, errors.New("invalid candidate execution identity")
	}
	expected := filepath.Join(dataDir, "orchestration", "worktrees", task.ID)
	if !samePath(filepath.Clean(workspace), filepath.Clean(expected)) {
		return nil, errors.New("candidate workspace is not owned by this task")
	}
	if err := orchestration.ValidateCodePaths(task.CodePaths); err != nil {
		return nil, err
	}
	scratch, err := os.CreateTemp(filepath.Dir(workspace), "candidate-index-*")
	if err != nil {
		return nil, err
	}
	index := scratch.Name()
	defer os.Remove(index)
	defer os.Remove(index + ".lock")
	if err = scratch.Close(); err != nil {
		return nil, err
	}
	// read-tree expects an absent index, not an empty file. Only this host-owned
	// temporary index is removed; no agent or user working tree is cleaned.
	if err = os.Remove(index); err != nil {
		return nil, err
	}
	git := candidateGit{project: task.Scope.Project, workspace: workspace, index: index}
	inputTree, err := git.inTree(ctx, "rev-parse", "--verify", base+"^{tree}")
	if err != nil {
		return nil, err
	}
	if _, err = git.inTree(ctx, "read-tree", base); err != nil {
		return nil, err
	}
	entries, err := git.inTree(ctx, "ls-files", "--stage", "-z")
	if err != nil {
		return nil, err
	}
	for _, entry := range strings.Split(entries, "\x00") {
		if strings.HasPrefix(entry, "160000 ") {
			return nil, errors.New("candidate snapshots do not support Git submodules yet")
		}
	}
	files, err := git.inTree(ctx, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	if err != nil {
		return nil, err
	}
	root, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		return nil, err
	}
	var total int64
	count := 0
	for _, name := range strings.Split(files, "\x00") {
		if name == "" {
			continue
		}
		count++
		if count > 20000 {
			return nil, errors.New("candidate exceeds 20000 repository files")
		}
		full := filepath.Join(workspace, filepath.FromSlash(name))
		parent, err := filepath.EvalSymlinks(filepath.Dir(full))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		rel, err := filepath.Rel(root, parent)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return nil, errors.New("candidate path traverses a directory symlink outside its worktree")
		}
		info, err := os.Lstat(full)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0 {
			return nil, errors.New("candidate contains unsupported special files")
		}
		if info.Mode()&os.ModeSymlink != 0 {
			if target, statErr := os.Stat(full); statErr == nil && target.IsDir() {
				resolved, resolveErr := filepath.EvalSymlinks(full)
				rel, relErr := filepath.Rel(root, resolved)
				if resolveErr != nil || relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
					return nil, errors.New("candidate directory symlink escapes its worktree")
				}
			}
		}
		total += info.Size()
		if info.Size() > 16<<20 || total > 128<<20 {
			return nil, errors.New("candidate source exceeds 16 MiB/file or 128 MiB total")
		}
	}
	if _, err = git.inTree(ctx, "add", "--all", "--", "."); err != nil {
		return nil, err
	}
	tree, err := git.inTree(ctx, "write-tree")
	if err != nil {
		return nil, err
	}
	tree = strings.TrimSpace(tree)
	entries, err = git.inTree(ctx, "ls-tree", "-r", "-z", tree)
	if err != nil {
		return nil, err
	}
	for _, entry := range strings.Split(entries, "\x00") {
		if strings.HasPrefix(entry, "160000 ") {
			return nil, errors.New("candidate snapshots do not support Git submodules yet")
		}
	}
	changed, err := git.inTree(ctx, "diff-tree", "--no-commit-id", "--name-only", "--no-renames", "-r", "-z", base, tree, "--")
	if err != nil {
		return nil, err
	}
	artifact := &orchestration.CodeArtifact{ID: task.ID, TaskID: task.ID, InputCommit: base, InputTree: strings.TrimSpace(inputTree), OutputTree: tree, CandidateOnly: true, StopEvidence: "root_process_exit"}
	for _, p := range strings.Split(changed, "\x00") {
		if p != "" {
			artifact.Paths = append(artifact.Paths, p)
		}
	}
	// Validate scope before writing a retained commit or publishing a ref.
	task.BaseCommit = base
	artifact.Commit = tree
	if err = orchestration.ValidateArtifact(task, artifact); err != nil {
		return nil, err
	}
	commit, err := git.inTree(ctx, "-c", "commit.gpgSign=false", "commit-tree", tree, "-p", base, "-m", "PiDeck candidate "+task.ID)
	if err != nil {
		return nil, err
	}
	artifact.Commit = strings.TrimSpace(commit)
	if err = orchestration.ValidateArtifact(task, artifact); err != nil {
		return nil, err
	}
	if _, err = git.inTree(ctx, "update-ref", "refs/pideck/orchestration/"+task.ID, artifact.Commit, ""); err != nil {
		return nil, err
	}
	return artifact, nil
}

func verifyDelegationCandidate(ctx context.Context, task orchestration.Task, workspace string) (*orchestration.Verification, error) {
	artifact := task.InputArtifact
	if artifact == nil || !orchestration.GitObjectID(artifact.Commit) || !orchestration.GitObjectID(artifact.InputCommit) || !orchestration.GitObjectID(artifact.OutputTree) || task.InputCommit != artifact.Commit {
		return nil, errors.New("invalid materialization input")
	}
	evidence := &orchestration.Verification{Check: orchestration.CandidateCheck, DefinitionHash: orchestration.CandidateCheckHash(), ArtifactID: artifact.ID, Commit: artifact.Commit, Tree: artifact.OutputTree}
	git := candidateGit{project: task.Scope.Project, workspace: workspace, index: filepath.Join(workspace, ".pideck-unused-index")}
	actual, err := git.inTree(ctx, "rev-parse", artifact.Commit+"^{tree}")
	if err != nil {
		return evidence, err
	}
	parents, err := git.inTree(ctx, "rev-list", "--parents", "-n", "1", artifact.Commit)
	if err != nil {
		return evidence, err
	}
	fields := strings.Fields(parents)
	if len(fields) != 2 || fields[0] != artifact.Commit || fields[1] != artifact.InputCommit {
		return evidence, errors.New("candidate commit has different provenance")
	}
	input, err := git.inTree(ctx, "rev-parse", artifact.InputCommit+"^{tree}")
	if err != nil {
		return evidence, err
	}
	if strings.TrimSpace(input) != artifact.InputTree {
		return evidence, errors.New("candidate input tree mismatch")
	}
	if strings.TrimSpace(actual) != artifact.OutputTree {
		return evidence, errors.New("materialized tree does not match candidate")
	}
	// Run the sole built-in check over immutable objects, not a mutable agent
	// worktree. No user-supplied command is accepted by this path.
	out, err := git.inTree(ctx, "-c", "core.whitespace=trailing-space,space-before-tab", "diff", "--no-ext-diff", "--no-textconv", "--check", artifact.InputCommit, artifact.Commit, "--")
	if len(out) > 8192 {
		out = out[:8192] + "\n[truncated]"
	}
	evidence.Output = out
	evidence.Passed = err == nil
	return evidence, err
}
