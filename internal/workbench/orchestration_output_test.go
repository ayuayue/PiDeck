//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"

	"example.com/pideck/internal/orchestration"
)

func TestDelegationTurnOutputRejectsTruncatedReview(t *testing.T) {
	artifact := &orchestration.CodeArtifact{ID: "candidate", Commit: strings.Repeat("a", 40), OutputTree: strings.Repeat("b", 40)}
	data, err := json.Marshal(orchestration.ReviewResult{SchemaVersion: "review.v1", ArtifactID: artifact.ID, Commit: artifact.Commit, Tree: artifact.OutputTree, Summary: "Inspected candidate", Verdict: "approve", Findings: []orchestration.ReviewFinding{}})
	if err != nil {
		t.Fatal(err)
	}
	padded := func(size int) string { return string(data) + strings.Repeat(" ", size-len(data)) }
	for _, tc := range []struct {
		name  string
		steps []turnStep
	}{
		{"later_step", []turnStep{{Text: padded((64 << 10) - 1)}, {Text: "trailing non-JSON content"}}},
		{"multibyte_boundary", []turnStep{{Text: padded((64<<10)-2) + "文 trailing non-JSON content"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			output := delegationTurnOutput(turn{Steps: tc.steps})
			if !utf8.ValidString(output) || len(output) > (64<<10)+64 {
				t.Fatal("fallback output lost its bounded UTF-8 representation")
			}
			if review, err := orchestration.ParseReview(output, artifact); review != nil || err == nil {
				t.Fatal("truncated output was accepted as an approving review")
			}
		})
	}
	output := delegationTurnOutput(turn{Steps: []turnStep{{Text: padded((64 << 10) - 1)}, {}}})
	if _, err := orchestration.ParseReview(output, artifact); err != nil {
		t.Fatalf("complete output at the limit was rejected: %v", err)
	}
}
