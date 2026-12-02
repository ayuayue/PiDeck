//go:build !js && !android && !ios

package orchestration

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseReview(t *testing.T) {
	artifact := &CodeArtifact{ID: "candidate", Commit: strings.Repeat("a", 40), OutputTree: strings.Repeat("b", 40)}
	valid := ReviewResult{SchemaVersion: "review.v1", ArtifactID: artifact.ID, Commit: artifact.Commit, Tree: artifact.OutputTree, Summary: "Inspected the candidate", Verdict: "approve", Findings: []ReviewFinding{}}
	encode := func(review ReviewResult) string {
		t.Helper()
		data, err := json.Marshal(review)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	for _, tc := range []struct {
		name   string
		modify func(*ReviewResult)
		suffix string
		gate   bool
		bad    bool
	}{
		{name: "approve"},
		{name: "warning", modify: func(r *ReviewResult) {
			r.Findings = []ReviewFinding{{Severity: "warning", Message: "Check edge case", Path: "src/main.go", Line: 3}}
		}},
		{name: "request_changes", modify: func(r *ReviewResult) { r.Verdict = "request_changes" }, gate: true},
		{name: "blocking_overrides_approve", modify: func(r *ReviewResult) {
			r.Findings = []ReviewFinding{{Severity: "blocking", Message: "Incorrect result"}}
		}, gate: true},
		{name: "wrong_version", modify: func(r *ReviewResult) { r.SchemaVersion = "review.v2" }, bad: true},
		{name: "wrong_artifact", modify: func(r *ReviewResult) { r.ArtifactID = "other" }, bad: true},
		{name: "wrong_commit", modify: func(r *ReviewResult) { r.Commit = strings.Repeat("c", 40) }, bad: true},
		{name: "wrong_tree", modify: func(r *ReviewResult) { r.Tree = strings.Repeat("c", 40) }, bad: true},
		{name: "missing_findings", modify: func(r *ReviewResult) { r.Findings = nil }, bad: true},
		{name: "unknown_verdict", modify: func(r *ReviewResult) { r.Verdict = "maybe" }, bad: true},
		{name: "empty_summary", modify: func(r *ReviewResult) { r.Summary = " " }, bad: true},
		{name: "oversize_summary", modify: func(r *ReviewResult) { r.Summary = strings.Repeat("文", 1366) }, bad: true},
		{name: "too_many_findings", modify: func(r *ReviewResult) {
			for range 65 {
				r.Findings = append(r.Findings, ReviewFinding{Severity: "info", Message: "Note"})
			}
		}, bad: true},
		{name: "unknown_severity", modify: func(r *ReviewResult) { r.Findings = []ReviewFinding{{Severity: "critical", Message: "Problem"}} }, bad: true},
		{name: "empty_message", modify: func(r *ReviewResult) { r.Findings = []ReviewFinding{{Severity: "info"}} }, bad: true},
		{name: "unsafe_path", modify: func(r *ReviewResult) {
			r.Findings = []ReviewFinding{{Severity: "info", Message: "Note", Path: "../outside"}}
		}, bad: true},
		{name: "negative_line", modify: func(r *ReviewResult) {
			r.Findings = []ReviewFinding{{Severity: "info", Message: "Note", Path: "src/main.go", Line: -1}}
		}, bad: true},
		{name: "line_without_path", modify: func(r *ReviewResult) { r.Findings = []ReviewFinding{{Severity: "info", Message: "Note", Line: 1}} }, bad: true},
		{name: "trailing_json", suffix: "{}", bad: true},
		{name: "trailing_prose", suffix: "done", bad: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			review := valid
			if tc.modify != nil {
				tc.modify(&review)
			}
			got, err := ParseReview(encode(review)+tc.suffix, artifact)
			if (err != nil) != (tc.bad || tc.gate) || (got == nil) != tc.bad {
				t.Fatalf("result=%+v err=%v", got, err)
			}
		})
	}
	for _, output := range []string{"plain report", "null", "[]", "```json\n" + encode(valid) + "\n```", strings.Replace(encode(valid), `"findings":[]`, `"findings":[],"unknown":true`, 1), strings.Repeat(" ", 64<<10) + encode(valid), encode(valid) + string([]byte{0xff})} {
		if got, err := ParseReview(output, artifact); got != nil || err == nil {
			t.Fatalf("invalid envelope accepted: %+v %v", got, err)
		}
	}
	if got, err := ParseReview(encode(valid), nil); got != nil || err == nil {
		t.Fatal("review accepted without candidate")
	}
}
