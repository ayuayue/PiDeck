//go:build !js && !android && !ios

package workbench

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/sergi/go-diff/diffmatchpatch"
)

// acpRecordedPatch runs on the wire reader, before the update is posted to
// the UI. The agent's old/new text is authoritative; no working-tree read.
func acpRecordedPatch(content json.RawMessage) string {
	var blocks []struct {
		Type    string  `json:"type"`
		Path    string  `json:"path"`
		OldText *string `json:"oldText"`
		NewText *string `json:"newText"`
	}
	if len(content) > 4<<20 || json.Unmarshal(content, &blocks) != nil {
		return ""
	}
	var patch strings.Builder
	for _, block := range blocks {
		if block.Type != "diff" || block.Path == "" || block.NewText == nil {
			continue
		}
		before := "" // ACP oldText:null means a newly created file.
		if block.OldText != nil {
			before = *block.OldText
		}
		patch.WriteString(textChangePatch(block.Path, before, *block.NewText))
	}
	return patch.String()
}

func acpToolRunWithPatch(run toolRun, patch string) toolRun {
	run.Diff = patch
	for _, file := range recordedFilePatches(patch) {
		run.Added += file.Added
		run.Removed += file.Removed
	}
	return run
}

// textChangePatch uses the existing line-diff dependency with bounded work.
// Keeping real line numbers and separate hunks lets the regular diff pane
// show ACP edits just like pi's recorded details.patch.
func textChangePatch(path, before, after string) string {
	if before == after || len(before)+len(after) > 2<<20 || strings.ContainsAny(path, "\r\n") {
		return ""
	}
	dmp := diffmatchpatch.New()
	dmp.DiffTimeout = 100 * time.Millisecond
	a, b, table := dmp.DiffLinesToChars(before, after)
	diffs := dmp.DiffCharsToLines(dmp.DiffMain(a, b, false), table)
	type line struct {
		prefix byte
		text   string
	}
	var lines []line
	for _, diff := range diffs {
		prefix := byte(' ')
		if diff.Type == diffmatchpatch.DiffDelete {
			prefix = '-'
		} else if diff.Type == diffmatchpatch.DiffInsert {
			prefix = '+'
		}
		for _, text := range strings.SplitAfter(diff.Text, "\n") {
			if text != "" {
				lines = append(lines, line{prefix, text})
			}
		}
	}
	if strings.ContainsAny(path, "\t\"") || strings.HasPrefix(path, " ") || strings.HasSuffix(path, " ") {
		path = strconv.Quote(path)
	}
	var out strings.Builder
	fmt.Fprintf(&out, "--- %s\n+++ %s\n", path, path)
	oldAt, newAt, cursor := 1, 1, 0
	for cursor < len(lines) {
		first := cursor
		for first < len(lines) && lines[first].prefix == ' ' {
			first++
		}
		if first == len(lines) {
			break
		}
		start := max(cursor, first-3)
		for _, line := range lines[cursor:start] {
			if line.prefix != '+' {
				oldAt++
			}
			if line.prefix != '-' {
				newAt++
			}
		}
		end := first + 1
		for next := end; next < len(lines); next++ {
			if lines[next].prefix != ' ' {
				if next-end > 6 {
					break
				}
				end = next + 1
			}
		}
		end = min(len(lines), end+3)
		oldN, newN := 0, 0
		for _, line := range lines[start:end] {
			if line.prefix != '+' {
				oldN++
			}
			if line.prefix != '-' {
				newN++
			}
		}
		oldStart, newStart := oldAt, newAt
		if oldN == 0 {
			oldStart--
		}
		if newN == 0 {
			newStart--
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", oldStart, oldN, newStart, newN)
		for _, line := range lines[start:end] {
			out.WriteByte(line.prefix)
			out.WriteString(line.text)
			if !strings.HasSuffix(line.text, "\n") {
				out.WriteString("\n\\ No newline at end of file\n")
			}
		}
		oldAt, newAt, cursor = oldAt+oldN, newAt+newN, end
	}
	return out.String()
}
