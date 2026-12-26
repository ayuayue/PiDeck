package main

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Run explicitly with PIDECK_SCALE_FIXTURE_DIR set to a directory on a
// volume with over 10 GiB free. The generated JSONL has no user data.
func TestScanTablePhysicalScale(t *testing.T) {
	fixtureRoot := os.Getenv("PIDECK_SCALE_FIXTURE_DIR")
	if fixtureRoot == "" {
		t.Skip("set PIDECK_SCALE_FIXTURE_DIR to run the opt-in physical disk test")
	}
	path := filepath.Join(fixtureRoot, "history-10gb.jsonl")
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	writer := bufio.NewWriterSize(file, 1<<20)
	parent, rows := "root", 1
	var size int64
	write := func(format string, args ...any) {
		n, writeErr := fmt.Fprintf(writer, format, args...)
		if writeErr != nil {
			t.Fatal(writeErr)
		}
		size += int64(n)
	}
	write("{\"id\":\"root\",\"type\":\"session\"}\n")
	message := func(role, content, stop string) {
		id := fmt.Sprintf("m%d", rows)
		write("{\"id\":%q,\"parentId\":%q,\"type\":\"message\",\"message\":{\"role\":%q,\"content\":[{\"type\":\"text\",\"text\":%q}],\"stopReason\":%q}}\n", id, parent, role, content, stop)
		parent = id
		rows++
	}
	payload := strings.Repeat("synthetic generated output ", 3915)
	var half struct {
		bytes int64
		rows  int
		last  string
	}
	for turn := 1; turn <= 100_000; turn++ {
		message("user", "question", "")
		if turn == 50_001 {
			for i := 1; i <= 10_000; i++ {
				toolID := fmt.Sprintf("call-%d", i)
				id := fmt.Sprintf("m%d", rows)
				write("{\"id\":%q,\"parentId\":%q,\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"toolCall\",\"id\":%q,\"name\":\"read\",\"arguments\":{}}],\"stopReason\":\"toolUse\"}}\n", id, parent, toolID)
				parent = id
				rows++
				id = fmt.Sprintf("m%d", rows)
				write("{\"id\":%q,\"parentId\":%q,\"type\":\"message\",\"message\":{\"role\":\"toolResult\",\"toolCallId\":%q,\"toolName\":\"read\",\"isError\":false,\"content\":[{\"type\":\"text\",\"text\":\"synthetic result\"}]}}\n", id, parent, toolID)
				parent = id
				rows++
			}
		}
		message("assistant", payload, "stop")
		if turn == 50_000 {
			half.bytes, half.rows, half.last = size, rows, parent
		}
	}
	if err := writer.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	if half.bytes < 5_000_000_000 || size < 10_000_000_000 {
		t.Fatalf("fixture undersized: %d / %d bytes", half.bytes, size)
	}
	info, err := os.Stat(path)
	if err != nil || info.Size() != size {
		t.Fatalf("physical fixture size differs: %v %v", info, err)
	}
	fmt.Printf("fixture bytes=%d, rows=%d, turns=100000, maxCallsPerTurn=10000\n", size, rows)
	for _, point := range []struct {
		bytes int64
		rows  int
		last  string
	}{{half.bytes, half.rows, half.last}, {size, rows, parent}} {
		runtime.GC()
		var peak atomic.Uint64
		done, halted := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(halted)
			ticker := time.NewTicker(75 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case <-done:
					return
				case <-ticker.C:
					var mem runtime.MemStats
					runtime.ReadMemStats(&mem)
					if mem.HeapAlloc > peak.Load() {
						peak.Store(mem.HeapAlloc)
					}
				}
			}
		}()
		start := time.Now()
		index, err := scanTable(path, point.bytes, 0)
		close(done)
		<-halted
		if err != nil || len(index.Entries) != point.rows || index.LastEntryID != point.last || !index.EndsWithNewline {
			t.Fatalf("wrong snapshot at %d: rows=%d last=%q err=%v", point.bytes, len(index.Entries), index.LastEntryID, err)
		}
		fmt.Printf("native cold scan bytes=%d rows=%d elapsed_ms=%d sampled_peak_go_heap_bytes=%d\n", point.bytes, point.rows, time.Since(start).Milliseconds(), peak.Load())
	}
}
