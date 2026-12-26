package main

import "fmt"

// Legacy callers use pageSize zero. New clients request bounded frames;
// slicing the cached table must not mutate the cache itself.
func indexPage(index table, offset, pageSize int) (any, error) {
	if pageSize == 0 && offset == 0 {
		return index, nil
	}
	total := len(index.Entries)
	if offset < 0 || offset > total || pageSize < 1 || pageSize > 2048 {
		return nil, fmt.Errorf("invalid index window")
	}
	if total == 0 {
		index.Entries = []displayEntry{}
	} else {
		index.Entries = index.Entries[offset:min(offset+pageSize, total)]
	}
	return struct {
		table
		Offset int `json:"offset"`
		Total  int `json:"total"`
	}{index, offset, total}, nil
}
