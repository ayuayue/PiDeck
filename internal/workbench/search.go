//go:build !js && !android && !ios

package workbench

// Searching every session's title and text. The index is read from the
// session files, capped per session, and kept in memory; a query then scans
// it without touching the disk. A rebuild lists the files first and reads
// them only when their metadata changed, so an idle window pays metadata.

import (
	"bufio"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"example.com/pideck/internal/sessionimport"
	"example.com/pideck/internal/viewkit"
)

// searchDoc is one session in the index.
type searchDoc struct {
	ID       string
	Title    string
	Cwd      string
	File     string
	External bool
	Updated  time.Time
	Text     string
}

// searchHit is one result: the session, the matched snippet and how many
// times the query occurs.
type searchHit struct {
	ID       string
	Title    string
	Cwd      string
	File     string
	External bool
	Updated  time.Time
	Snippet  string
	Count    int
	InTitle  bool
}

// searchTextLimit caps what one session contributes, in bytes.
const searchTextLimit = 16 << 10

// searchFileLimit caps how many session files are indexed.
const searchFileLimit = 3000

// searchFile is one file a build reads, with the metadata its stamp needs.
type searchFile struct {
	path string
	mod  time.Time
	size int64
}

// searchSource is what one build reads: the session files under the roots,
// newest first and capped, and the ACP archives. Listing them costs metadata
// alone, so a build can ask its stamp whether reading is worth it at all.
type searchSource struct {
	files    []searchFile
	archives []searchFile
}

// collectSearchSources lists what a build would read.
func collectSearchSources(roots []string, acpDir string) searchSource {
	var src searchSource
	seen := map[string]bool{}
	for _, root := range roots {
		if root == "" {
			continue
		}
		_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(strings.ToLower(d.Name()), ".jsonl") {
				return nil
			}
			clean := filepath.Clean(path)
			if seen[clean] {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			seen[clean] = true
			src.files = append(src.files, searchFile{path: clean, mod: info.ModTime(), size: info.Size()})
			return nil
		})
	}
	sort.Slice(src.files, func(i, j int) bool { return src.files[i].mod.After(src.files[j].mod) })
	if len(src.files) > searchFileLimit {
		src.files = src.files[:searchFileLimit]
	}
	src.archives = listACPArchives(acpDir)
	return src
}

// listACPArchives lists the ACP archive files a build would read.
func listACPArchives(dir string) []searchFile {
	if dir == "" {
		return nil
	}
	entries, _ := os.ReadDir(dir)
	var files []searchFile
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".json") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, searchFile{path: filepath.Join(dir, e.Name()), mod: info.ModTime(), size: info.Size()})
	}
	return files
}

// stamp fingerprints the metadata a build's result depends on: which files it
// would read, how big they are and when they changed. Two equal stamps mean the
// published index already holds what a rebuild would produce.
func (src searchSource) stamp() uint64 {
	const offset, prime = 14695981039346656037, 1099511628211
	h := uint64(offset)
	mix := func(f searchFile) {
		for i := 0; i < len(f.path); i++ {
			h ^= uint64(f.path[i])
			h *= prime
		}
		h ^= uint64(f.size)
		h *= prime
		h ^= uint64(f.mod.UnixNano())
		h *= prime
	}
	for _, f := range src.archives {
		mix(f)
	}
	for _, f := range src.files {
		mix(f)
	}
	return h
}

// docs reads the listed files into the index, archives first: an ID seen there
// wins over the same session's JSONL.
func (src searchSource) docs() []searchDoc {
	var docs []searchDoc
	seenID := map[string]bool{}
	for _, f := range src.archives {
		doc, ok := readACPArchive(f.path)
		if !ok || seenID[doc.ID] {
			continue
		}
		seenID[doc.ID] = true
		docs = append(docs, doc)
	}
	for _, f := range src.files {
		doc, ok := readSearchDoc(f.path)
		if !ok || seenID[doc.ID] {
			continue
		}
		seenID[doc.ID] = true
		docs = append(docs, doc)
	}
	return docs
}

// readACPArchive reads one ACP archive into the index.
func readACPArchive(path string) (searchDoc, bool) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return searchDoc{}, false
	}
	var arch acpArchive
	if json.Unmarshal(raw, &arch) != nil || arch.ID == "" || arch.Cwd == "" {
		return searchDoc{}, false
	}
	var text strings.Builder
	for _, t := range arch.Turns {
		if t.Prompt != "" {
			text.WriteString("用户：" + t.Prompt + "\n")
		}
		for _, st := range t.Steps {
			if st.Thinking != "" {
				text.WriteString(st.Thinking + "\n")
			}
			if st.Text != "" {
				text.WriteString(st.Text + "\n")
			}
			for _, tool := range st.Tools {
				text.WriteString(tool.Name + " " + tool.Detail + " " + tool.Output + "\n")
			}
		}
		if t.Final != "" {
			text.WriteString(t.Final + "\n")
		}
		if text.Len() > searchTextLimit {
			break
		}
	}
	title := arch.Title
	if title == "" {
		title = "ACP 会话"
	}
	body := text.String()
	if len(body) > searchTextLimit {
		body = body[:searchTextLimit]
	}
	return searchDoc{ID: arch.ID, Title: title, Cwd: arch.Cwd, File: path,
		Updated: arch.Updated, Text: body}, true
}

// readSearchDoc reads one session's title and a bounded text.
func readSearchDoc(path string) (searchDoc, bool) {
	f, err := os.Open(path)
	if err != nil {
		return searchDoc{}, false
	}
	defer f.Close()
	doc := searchDoc{File: path}
	if info, err := f.Stat(); err == nil {
		doc.Updated = info.ModTime()
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	var text strings.Builder
	firstUser := ""
	importSource := ""
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var entry struct {
			Type      string          `json:"type"`
			Timestamp string          `json:"timestamp"`
			Cwd       string          `json:"cwd"`
			ID        string          `json:"id"`
			Name      string          `json:"name"`
			Source    string          `json:"source"`
			Message   json.RawMessage `json:"message"`
		}
		if json.Unmarshal(line, &entry) != nil {
			continue
		}
		if strings.HasSuffix(entry.Type, "_import") && entry.Source != "" {
			importSource = entry.Source
		}
		switch entry.Type {
		case "session":
			doc.ID, doc.Cwd = entry.ID, filepath.Clean(entry.Cwd)
		case "session_info":
			if entry.Name != "" {
				doc.Title = entry.Name
			}
		case "message":
			var msg piMessage
			if json.Unmarshal(entry.Message, &msg) != nil {
				continue
			}
			if msg.Role != "user" && msg.Role != "assistant" {
				continue
			}
			body := strings.TrimSpace(msg.text())
			if body == "" {
				continue
			}
			if msg.Role == "user" && firstUser == "" {
				firstUser = body
			}
			if text.Len() < searchTextLimit {
				text.WriteString(body)
				text.WriteByte('\n')
			}
		}
		if t, err := time.Parse(time.RFC3339Nano, entry.Timestamp); err == nil && t.After(doc.Updated) {
			doc.Updated = t
		}
	}
	if doc.ID == "" {
		return searchDoc{}, false
	}
	doc.Title = sessionimport.TitleWithoutSource(importSource, doc.Title)
	if doc.Title == "" {
		doc.Title = viewkit.FirstLine(firstUser, 48)
	}
	if doc.Title == "" {
		doc.Title = "未命名会话"
	}
	doc.Text = text.String()
	if len(doc.Text) > searchTextLimit {
		doc.Text = doc.Text[:searchTextLimit]
	}
	return doc, true
}

// matchSearch finds the query in titles and text, best first.
func matchSearch(ctx context.Context, docs []searchDoc, query string, limit int) []searchHit {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return nil
	}
	var hits []searchHit
	phonetic := pinyinQuery(q)
	for _, d := range docs {
		if ctx.Err() != nil {
			return nil
		}
		inTitle := strings.Contains(strings.ToLower(d.Title), q) || matchesPinyin(d.Title, phonetic)
		lower := strings.ToLower(d.Text)
		count := strings.Count(lower, q)
		if !inTitle && count == 0 {
			continue
		}
		snippet := ""
		if idx := strings.Index(lower, q); idx >= 0 {
			snippet = searchSnippet(d.Text, idx, 70)
		}
		if snippet == "" && inTitle {
			snippet = viewkit.FirstLine(d.Text, 100)
		}
		hits = append(hits, searchHit{ID: d.ID, Title: d.Title, Cwd: d.Cwd, File: d.File,
			External: d.External, Updated: d.Updated, Snippet: snippet, Count: count, InTitle: inTitle})
	}
	sort.Slice(hits, func(i, j int) bool {
		if hits[i].InTitle != hits[j].InTitle {
			return hits[i].InTitle
		}
		if hits[i].Updated != hits[j].Updated {
			return hits[i].Updated.After(hits[j].Updated)
		}
		return hits[i].Title < hits[j].Title
	})
	if limit > 0 && len(hits) > limit {
		hits = hits[:limit]
	}
	return hits
}

// searchSnippet cuts a one-line window around a byte offset.
func searchSnippet(text string, at, width int) string {
	runes := []rune(text)
	runeAt := len([]rune(text[:at]))
	start := max(0, runeAt-width)
	end := min(len(runes), runeAt+width)
	piece := strings.Join(strings.Fields(string(runes[start:end])), " ")
	if start > 0 {
		piece = "…" + piece
	}
	if end < len(runes) {
		piece += "…"
	}
	return piece
}
