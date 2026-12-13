package main

import (
	"fmt"
	"testing"
	"time"

	"pideck/mobile/internal/app"
)

func TestMergeMessagesPagesWithoutDuplicates(t *testing.T) {
	tail := make([]app.Message, 40)
	for i := range tail {
		tail[i] = app.Message{ID: fmt.Sprintf("m%d", 45+i), Role: "assistant", Text: "tail", CreatedAt: time.Unix(int64(45+i), 0)}
	}
	older := make([]app.Message, 40)
	for i := range older {
		older[i] = app.Message{ID: fmt.Sprintf("m%d", 5+i), Role: "user", Text: "old", CreatedAt: time.Unix(int64(5+i), 0)}
	}
	merged := mergeMessages(tail, older, true)
	if len(merged) != 80 {
		t.Fatalf("first page merge = %d messages, want 80", len(merged))
	}
	// Replaying the same page after a reconnect must not duplicate rows.
	merged = mergeMessages(merged, tail, false)
	if len(merged) != 80 {
		t.Fatalf("replayed page duplicated rows: %d", len(merged))
	}
	if merged[0].ID != "m5" || merged[len(merged)-1].ID != "m84" {
		t.Fatalf("page order lost: first=%s last=%s", merged[0].ID, merged[len(merged)-1].ID)
	}
}

func TestMergeMessagesUpdatesStableIDAndKeepsPending(t *testing.T) {
	base := []app.Message{
		{ID: "m1", Role: "assistant", Text: "half"},
		{ID: "mobile-1", Role: "user", Text: "待确认", Pending: true},
	}
	incoming := []app.Message{
		{ID: "m1", Role: "assistant", Text: "complete", Pending: false},
		{ID: "m2", Role: "assistant", Text: "next"},
	}
	merged := mergeMessages(base, incoming, false)
	if len(merged) != 3 {
		t.Fatalf("stable-id merge produced %d rows", len(merged))
	}
	if merged[0].Text != "complete" {
		t.Fatalf("same id must replace content in place: %+v", merged[0])
	}
	if !merged[1].Pending || merged[1].ID != "mobile-1" {
		t.Fatalf("pending local turn was dropped: %+v", merged[1])
	}
	if merged[2].ID != "m2" {
		t.Fatalf("new row not appended: %+v", merged[2])
	}
}
