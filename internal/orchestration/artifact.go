//go:build !js && !android && !ios

package orchestration

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path"
	"strings"
)

// CodeArtifact is an immutable candidate, not acceptance or proof that escaped
// descendants stopped. Commit has InputCommit as its one parent; its delta is
// relative to InputTree, never an ambiguous cumulative patch.
type CodeArtifact struct {
	ID            string   `json:"id"`
	TaskID        string   `json:"taskId"`
	InputCommit   string   `json:"inputCommit"`
	InputTree     string   `json:"inputTree"`
	Commit        string   `json:"commit"`
	OutputTree    string   `json:"outputTree"`
	Paths         []string `json:"paths"`
	CandidateOnly bool     `json:"candidateOnly"`
	StopEvidence  string   `json:"stopEvidence"`
}

// Verification covers only the built-in Git whitespace/conflict-marker check.
// It is not a claim that project tests, semantics or security were checked.
type Verification struct {
	Check          string `json:"check"`
	DefinitionHash string `json:"definitionHash"`
	ArtifactID     string `json:"artifactId"`
	Commit         string `json:"commit"`
	Tree           string `json:"tree"`
	Passed         bool   `json:"passed"`
	Output         string `json:"output,omitempty"`
}

const CandidateCheck = "git_diff_check.v1"

func CandidateCheckHash() string {
	sum := sha256.Sum256([]byte("git -c core.whitespace=trailing-space,space-before-tab diff --no-ext-diff --no-textconv --check inputCommit candidateCommit --"))
	return hex.EncodeToString(sum[:])
}
func ValidateVerification(artifact *CodeArtifact, check *Verification) error {
	if artifact == nil || check == nil || check.Check != CandidateCheck || check.DefinitionHash != CandidateCheckHash() || check.ArtifactID != artifact.ID || check.Commit != artifact.Commit || check.Tree != artifact.OutputTree || !check.Passed {
		return errors.New("candidate check missing, failed or bound to different code")
	}
	return nil
}
func GitObjectID(id string) bool {
	if len(id) != 40 && len(id) != 64 {
		return false
	}
	_, err := hex.DecodeString(id)
	return err == nil
}
func ValidateCodePaths(paths []string) error {
	if len(paths) == 0 || len(paths) > 32 {
		return errors.New("code workflow requires 1-32 allowed repository-relative paths")
	}
	for _, p := range paths {
		if p == "" || len(p) > 512 || strings.ContainsAny(p, "\\\x00\r\n:") || strings.HasPrefix(p, "/") || path.Clean(p) != p || p == ".." || strings.HasPrefix(p, "../") || p == ".git" || strings.HasPrefix(p, ".git/") {
			return errors.New("invalid allowed code path")
		}
	}
	return nil
}
func CodePathAllowed(name string, allowed []string) bool {
	if name == ".git" || strings.HasPrefix(name, ".git/") || path.Clean(name) != name || strings.HasPrefix(name, "/") || name == ".." || strings.HasPrefix(name, "../") {
		return false
	}
	for _, p := range allowed {
		if p == "." || p == name || strings.HasPrefix(name, p+"/") {
			return true
		}
	}
	return false
}
func ValidateArtifact(task Task, artifact *CodeArtifact) error {
	if artifact == nil || artifact.ID != task.ID || artifact.TaskID != task.ID || artifact.InputCommit != task.BaseCommit || !artifact.CandidateOnly || artifact.StopEvidence != "root_process_exit" {
		return errors.New("missing or mismatched candidate artifact provenance")
	}
	for _, id := range []string{artifact.InputCommit, artifact.InputTree, artifact.Commit, artifact.OutputTree} {
		if !GitObjectID(id) {
			return errors.New("invalid candidate Git object")
		}
	}
	if len(artifact.Paths) > 256 {
		return errors.New("candidate exceeds 256 changed paths")
	}
	for _, p := range artifact.Paths {
		if !CodePathAllowed(p, task.CodePaths) {
			return errors.New("candidate changed a path outside the authorized artifact scope")
		}
	}
	return nil
}
