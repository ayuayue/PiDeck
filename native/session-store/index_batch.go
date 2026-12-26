package main

import (
	"runtime"
	"sync"
)

// Only parse independent JSON records concurrently. The scanner alone splits
// lines and assigns byte offsets; the reducer alone publishes in file order.
// Small appends and single giant lines never pay for a worker pool.
const indexBatchBytes = 4 << 20
const indexBatchRows = 512

type indexRecord struct {
	line           string
	offset, length int64
	oversize       bool
	entry          displayEntry
	ok             bool
}

type indexBatch struct {
	records []indexRecord
	bytes   int
}

func (b *indexBatch) add(dst *table, data []byte, offset, length int64, oversize bool) {
	if b.bytes+len(data) > indexBatchBytes {
		b.commit(dst)
	}
	b.records = append(b.records, indexRecord{line: string(data), offset: offset, length: length, oversize: oversize})
	b.bytes += len(data)
	if b.bytes >= indexBatchBytes || len(b.records) >= indexBatchRows {
		b.commit(dst)
	}
}

func (b *indexBatch) commit(dst *table) {
	if len(b.records) == 0 {
		return
	}
	workers := min(6, runtime.GOMAXPROCS(0), len(b.records))
	if b.bytes < 256<<10 {
		workers = 1
	}
	// A fixed stride avoids a per-row channel. Use contiguous pairs of nearby
	// lines so alternating short questions and long replies share workers.
	parse := func(worker int) {
		for i := worker * 2; i < len(b.records); i += workers * 2 {
			for j := i; j < min(i+2, len(b.records)); j++ {
				r := &b.records[j]
				if r.oversize {
					r.entry, r.ok = parseOversizedEntry(r.line, r.offset, r.length)
				} else {
					r.entry, r.ok = parseIndexEntry(r.line, r.offset, r.length)
				}
			}
		}
	}
	var wg sync.WaitGroup
	for i := 1; i < workers; i++ {
		wg.Go(func() { parse(i) })
	}
	parse(0)
	wg.Wait()
	for i := range b.records {
		r := &b.records[i]
		if r.oversize {
			dst.OversizedLines++
		}
		if r.ok {
			dst.Entries = append(dst.Entries, r.entry)
			dst.LastEntryID = r.entry.ID
		}
	}
	clear(b.records)
	b.records = b.records[:0]
	b.bytes = 0
}
