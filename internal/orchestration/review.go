//go:build !js && !android && !ios

package orchestration

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

// ReviewResult is the candidate-bound semantic verdict, not project verification
// or permission to apply the candidate. Finding paths are annotations, never I/O.
type ReviewResult struct {
	SchemaVersion string          `json:"schemaVersion"`
	ArtifactID    string          `json:"artifactId"`
	Commit        string          `json:"commit"`
	Tree          string          `json:"tree"`
	Summary       string          `json:"summary"`
	Verdict       string          `json:"verdict"`
	Findings      []ReviewFinding `json:"findings"`
}

type ReviewFinding struct {
	Severity string `json:"severity"`
	Message  string `json:"message"`
	Path     string `json:"path,omitempty"`
	Line     int    `json:"line,omitempty"`
}

const reviewInstructions = `Return only one JSON object, without Markdown fences or surrounding prose, using this exact review.v1 shape:
{"schemaVersion":"review.v1","artifactId":"<candidate id>","commit":"<candidate commit>","tree":"<candidate outputTree>","summary":"<review summary>","verdict":"approve","findings":[]}
Copy artifactId from the id, commit from the commit, and tree from the outputTree in Materialized candidate. verdict must be approve or request_changes. Each finding has severity (blocking, warning or info), message, and optional repository-relative path and positive line (line requires path). Include findings even when empty. Use at most 64 findings, 4096 UTF-8 bytes per summary/message, 512 bytes per path and 64 KiB for the entire result. request_changes or any blocking finding fails the review gate; approval is not code acceptance.`

// ParseReview keeps a validated negative verdict as evidence alongside its gate
// error. Malformed or mismatched output never becomes a trusted review result.
func ParseReview(output string, artifact *CodeArtifact) (*ReviewResult, error) {
	if len(output) > 64<<10 || !utf8.ValidString(output) {
		return nil, errors.New("review.v1: output exceeds 64 KiB or is not UTF-8")
	}
	var review ReviewResult
	decoder := json.NewDecoder(strings.NewReader(output))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&review); err != nil {
		return nil, fmt.Errorf("review.v1: invalid result: %w", err)
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, errors.New("review.v1: expected one JSON object")
	}
	if review.SchemaVersion != "review.v1" || !reviewText(review.Summary, 4096) || review.Findings == nil || len(review.Findings) > 64 {
		return nil, errors.New("review.v1: invalid schemaVersion, summary or findings")
	}
	if artifact == nil || review.ArtifactID != artifact.ID || review.Commit != artifact.Commit || review.Tree != artifact.OutputTree {
		return nil, errors.New("review.v1: result is bound to different code")
	}
	if review.Verdict != "approve" && review.Verdict != "request_changes" {
		return nil, errors.New("review.v1: verdict must be approve or request_changes")
	}
	blocking := false
	for i, finding := range review.Findings {
		if finding.Severity != "blocking" && finding.Severity != "warning" && finding.Severity != "info" {
			return nil, fmt.Errorf("review.v1: findings[%d].severity is invalid", i)
		}
		if !reviewText(finding.Message, 4096) || finding.Line < 0 || (finding.Line != 0 && finding.Path == "") || (finding.Path != "" && (finding.Path == "." || ValidateCodePaths([]string{finding.Path}) != nil)) {
			return nil, fmt.Errorf("review.v1: findings[%d] has invalid message or location", i)
		}
		blocking = blocking || finding.Severity == "blocking"
	}
	if review.Verdict == "request_changes" || blocking {
		return &review, errors.New("review.v1: review gate failed (request_changes or blocking findings)")
	}
	return &review, nil
}

func reviewText(value string, limit int) bool {
	return len(value) <= limit && strings.TrimSpace(value) != ""
}
