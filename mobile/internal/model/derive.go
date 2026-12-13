package model

import (
	"fmt"
	"path"
	"sort"
	"strings"
	"time"

	"pideck/mobile/internal/app"
)

// ProjectName shortens a workspace path to its folder name.
func ProjectName(p string) string {
	p = strings.TrimRight(strings.ReplaceAll(p, "\\", "/"), "/")
	if p == "" {
		return "项目"
	}
	if name := path.Base(p); name != "" && name != "." {
		return name
	}
	return p
}

// SortSessions orders conversations by recent activity, newest first.
func SortSessions(list []app.Session) {
	sort.SliceStable(list, func(i, j int) bool {
		return list[i].UpdatedAt.After(list[j].UpdatedAt)
	})
}

// FilterSessions keeps sessions whose title, preview, project or model match
// every whitespace separated term of the query. Terms match case-insensitively.
func FilterSessions(list []app.Session, query string) []app.Session {
	terms := strings.Fields(strings.ToLower(query))
	if len(terms) == 0 {
		return list
	}
	out := make([]app.Session, 0, len(list))
	for _, s := range list {
		hay := strings.ToLower(strings.Join([]string{
			s.Title, s.Preview, ProjectName(s.ProjectPath), s.ModelID,
		}, "\x00"))
		ok := true
		for _, t := range terms {
			if !strings.Contains(hay, t) {
				ok = false
				break
			}
		}
		if ok {
			out = append(out, s)
		}
	}
	return out
}

// Running returns sessions with a live runtime, busiest first.
func Running(list []app.Session) []app.Session {
	out := make([]app.Session, 0, len(list))
	for _, s := range list {
		if s.Running {
			out = append(out, s)
		}
	}
	rank := func(status string) int {
		switch strings.ToLower(status) {
		case "working", "running", "streaming":
			return 0
		case "waiting", "waitingforinput", "waiting_for_input", "approval":
			return 1
		default:
			return 2
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(out[i].RunStatus) < rank(out[j].RunStatus) })
	return out
}

// Grouped is one project's conversation list.
type Grouped struct {
	Project  app.Project
	Sessions []app.Session
}

// GroupByProject groups sessions under projects in desktop order, keeps
// unknown project ids under a synthetic project, and sorts each group.
func GroupByProject(projects []app.Project, sessions []app.Session) []Grouped {
	byID := make(map[string][]app.Session, len(projects))
	for _, s := range sessions {
		byID[s.ProjectID] = append(byID[s.ProjectID], s)
	}
	out := make([]Grouped, 0, len(projects)+1)
	seen := map[string]bool{}
	for _, p := range projects {
		seen[p.ID] = true
		g := Grouped{Project: p, Sessions: byID[p.ID]}
		SortSessions(g.Sessions)
		out = append(out, g)
	}
	var orphan []app.Session
	for id, list := range byID {
		if !seen[id] {
			orphan = append(orphan, list...)
		}
	}
	if len(orphan) > 0 {
		SortSessions(orphan)
		out = append(out, Grouped{Project: app.Project{ID: "", Name: "其他会话"}, Sessions: orphan})
	}
	return out
}

// RelativeTime writes an age in Chinese, coarse enough to stay calm.
func RelativeTime(now, t time.Time) string {
	if t.IsZero() {
		return ""
	}
	d := now.Sub(t)
	switch {
	case d < 0:
		return "刚刚"
	case d < time.Minute:
		return "刚刚"
	case d < time.Hour:
		return fmt.Sprintf("%d 分钟前", int(d.Minutes()))
	case d < 24*time.Hour:
		return fmt.Sprintf("%d 小时前", int(d.Hours()))
	case d < 48*time.Hour:
		return "昨天"
	case d < 7*24*time.Hour:
		return fmt.Sprintf("%d 天前", int(d.Hours()/24))
	default:
		return t.Format("1月2日")
	}
}

// SessionSubtitle is the one-line second row of a session card.
func SessionSubtitle(s app.Session) string {
	parts := make([]string, 0, 3)
	if p := ProjectName(s.ProjectPath); p != "" {
		parts = append(parts, p)
	}
	if s.ModelID != "" {
		parts = append(parts, ShortModel(s.ModelID))
	}
	if s.MessageCount > 0 {
		parts = append(parts, fmt.Sprintf("%d 条", s.MessageCount))
	}
	return strings.Join(parts, " · ")
}

// ShortModel trims a provider prefix and keeps the readable tail.
func ShortModel(id string) string {
	if i := strings.LastIndex(id, "/"); i >= 0 && i < len(id)-1 {
		return id[i+1:]
	}
	return id
}

// RunBadge is the short status shown beside a running session.
func RunBadge(status string) string {
	switch strings.ToLower(status) {
	case "working", "running", "streaming":
		return "运行中"
	case "waiting", "waitingforinput", "waiting_for_input", "approval":
		return "待审批"
	case "error", "failed":
		return "出错"
	case "idle", "stopped", "":
		return ""
	default:
		return status
	}
}

// ThinkingLabel names a reasoning level in Chinese.
func ThinkingLabel(level string) string {
	switch strings.ToLower(level) {
	case "off", "none":
		return "不思考"
	case "minimal":
		return "极少"
	case "low":
		return "低"
	case "medium":
		return "中"
	case "high":
		return "高"
	case "xhigh", "extra-high":
		return "极高"
	case "max":
		return "最大"
	default:
		return level
	}
}

// PermissionLabel names a permission preset in Chinese.
func PermissionLabel(preset string) string {
	switch preset {
	case "read-only":
		return "只读"
	case "workspace-write":
		return "工作区可写"
	case "danger-full-access":
		return "完全访问"
	default:
		return preset
	}
}

// BackendLabel names a session backend.
func BackendLabel(b string) string {
	switch b {
	case "pi":
		return "Pi"
	case "dsh":
		return "DSH"
	case "acp":
		return "ACP"
	case "":
		return "Pi"
	default:
		return strings.ToUpper(b)
	}
}

// ToolLine summarizes a tool call on one line, folding its detail.
func ToolLine(t app.Tool) string {
	name := t.Name
	if name == "" {
		name = "工具"
	}
	detail := Collapse(t.Detail, 90)
	if detail == "" {
		return name
	}
	return name + " · " + detail
}

// Collapse flattens whitespace and truncates by runes.
func Collapse(s string, limit int) string {
	s = strings.Join(strings.Fields(s), " ")
	r := []rune(s)
	if len(r) <= limit {
		return s
	}
	return string(r[:limit]) + "…"
}

// Preview is a one-line excerpt of a message body.
func Preview(text string, limit int) string {
	return Collapse(text, limit)
}

// Block is a run of message text with one presentation.
type Block struct {
	Code     bool
	Language string
	Text     string
}

// Blocks splits a message into prose and fenced code. Unclosed fences count
// as code to the end, so a streaming reply renders progressively.
func Blocks(text string) []Block {
	var out []Block
	var prose []string
	flush := func() {
		body := strings.TrimSpace(strings.Join(prose, "\n"))
		if body != "" {
			out = append(out, Block{Text: body})
		}
		prose = prose[:0]
	}
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	inCode, lang, fence := false, "", ""
	var code []string
	for _, line := range lines {
		trim := strings.TrimSpace(line)
		if !inCode && strings.HasPrefix(trim, "```") {
			flush()
			inCode = true
			lang = strings.TrimSpace(strings.TrimPrefix(trim, "```"))
			fence = trim
			code = code[:0]
			continue
		}
		if inCode {
			if trim == "```" || (fence != "" && trim == fence) {
				out = append(out, Block{Code: true, Language: lang, Text: strings.Join(code, "\n")})
				inCode = false
				continue
			}
			code = append(code, line)
			continue
		}
		prose = append(prose, line)
	}
	if inCode {
		out = append(out, Block{Code: true, Language: lang, Text: strings.Join(code, "\n")})
	} else {
		flush()
	}
	return out
}

// TitleOr keeps a minimum, readable title for untitled conversations.
func TitleOr(title string) string {
	if t := strings.TrimSpace(title); t != "" {
		return t
	}
	return "未命名会话"
}
