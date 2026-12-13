package model

import (
	"errors"
	"testing"
	"time"

	"pideck/mobile/internal/app"
)

func TestParseInvite(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		url  string
		code string
		err  error
	}{
		{"scheme+encoded", "pideck://pair?url=https%3A%2F%2Fbox.tailnet.ts.net&code=12345678", "https://box.tailnet.ts.net", "12345678", nil},
		{"trailing slash", "pideck://pair?url=https%3A%2F%2Fbox.tailnet.ts.net%2F&code=87654321", "https://box.tailnet.ts.net", "87654321", nil},
		{"spaced code and zero width", "\u200b pideck://pair?url=https://box.example.com&code=1234 5678 ", "https://box.example.com", "12345678", nil},
		{"missing url", "pideck://pair?code=12345678", "", "", ErrInviteURL},
		{"short code", "pideck://pair?url=https://box.example.com&code=1234567", "", "", ErrInviteCode},
		{"letters in code", "pideck://pair?url=https://box.example.com&code=1234abcd", "", "", ErrInviteCode},
		{"wrong scheme", "https://box.example.com/?code=12345678", "", "", ErrInviteScheme},
		{"plain http remote", "pideck://pair?url=http%3A%2F%2Fbox.example.com&code=12345678", "", "", ErrInviteInsecure},
		{"loopback http ok", "pideck://pair?url=http%3A%2F%2F127.0.0.1%3A8787&code=12345678", "http://127.0.0.1:8787", "12345678", nil},
		{"empty", "   ", "", "", ErrInviteEmpty},
		{"userinfo rejected", "pideck://pair?url=https%3A%2F%2Fu%3Ap%40box.example.com&code=12345678", "", "", ErrInviteURLForm},
		{"port rejected", "pideck://pair?url=https%3A%2F%2Fbox.example.com%3Aabc&code=12345678", "", "", ErrInviteURLForm},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, err := ParseInvite(c.raw)
			if c.err != nil {
				if !errors.Is(err, c.err) {
					t.Fatalf("want %v, got %v", c.err, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.BaseURL != c.url || got.Code != c.code {
				t.Fatalf("got %+v, want url=%q code=%q", got, c.url, c.code)
			}
		})
	}
}

func TestManualInvite(t *testing.T) {
	got, err := ManualInvite("box.tailnet.ts.net/", "12345678")
	if err != nil {
		t.Fatal(err)
	}
	if got.BaseURL != "https://box.tailnet.ts.net" || got.Code != "12345678" {
		t.Fatalf("got %+v", got)
	}
	if _, err := ManualInvite("", "12345678"); !errors.Is(err, ErrInviteURL) {
		t.Fatalf("want ErrInviteURL, got %v", err)
	}
	if _, err := ManualInvite("https://host", "1234"); !errors.Is(err, ErrInviteCode) {
		t.Fatalf("want ErrInviteCode, got %v", err)
	}
	// A pasted full invite wins over the code field.
	got, err = ManualInvite("pideck://pair?url=https%3A%2F%2Fa.example.com&code=11112222", "99999999")
	if err != nil || got.Code != "11112222" {
		t.Fatalf("got %+v err=%v", got, err)
	}
}

func TestHealthBackoff(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	var h Health
	h.Start()
	if h.Phase != PhaseConnecting {
		t.Fatalf("phase %v", h.Phase)
	}
	h.Succeeded()
	if h.Phase != PhaseOnline || !h.RetryAt.IsZero() {
		t.Fatalf("after success: %+v", h)
	}
	for i, want := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second, 15 * time.Second, 30 * time.Second, 30 * time.Second} {
		d := h.Failed(Failure{Message: "boom"}, now)
		if d != want {
			t.Fatalf("attempt %d: want %v, got %v", i+1, want, d)
		}
		if h.Phase != PhaseReconnecting || !h.RetryAt.Equal(now.Add(want)) {
			t.Fatalf("attempt %d: %+v", i+1, h)
		}
		if h.Waiting(now) != want || h.Due(now) {
			t.Fatalf("attempt %d waiting: %v due=%v", i+1, h.Waiting(now), h.Due(now))
		}
		if !h.Due(now.Add(want)) {
			t.Fatalf("attempt %d not due at retry time", i+1)
		}
	}
	h.Succeeded()
	if h.Failures != 0 || h.Phase != PhaseOnline {
		t.Fatalf("reset: %+v", h)
	}
}

func TestHealthAuthStops(t *testing.T) {
	now := time.Now()
	var h Health
	h.Succeeded()
	h.Failed(Failure{Message: "401 Unauthorized", Auth: true}, now)
	if h.Phase != PhaseUnauthorized || !h.RetryAt.IsZero() || h.Waiting(now) != 0 {
		t.Fatalf("auth failure should not schedule: %+v", h)
	}
}

func TestClassify(t *testing.T) {
	if f := Classify(errors.New("HTTP 401: bad token"), false); !f.Auth {
		t.Fatal("401 should be auth")
	}
	if f := Classify(errors.New("connection refused"), true); f.Auth || !f.Offline {
		t.Fatalf("network failure misclassified: %+v", f)
	}
	if f := Classify(errors.New(""), false); f.Message == "" {
		t.Fatal("empty message not filled")
	}
}

func TestFilterAndSort(t *testing.T) {
	now := time.Now()
	list := []app.Session{
		{ID: "a", Title: "修复登录", Preview: "token 过期", ProjectPath: "/work/alpha", UpdatedAt: now.Add(-time.Hour)},
		{ID: "b", Title: "设计文档", Preview: "schema", ProjectPath: "/work/beta", UpdatedAt: now},
	}
	SortSessions(list)
	if list[0].ID != "b" {
		t.Fatalf("order: %v", list)
	}
	if got := FilterSessions(list, "token"); len(got) != 1 || got[0].ID != "a" {
		t.Fatalf("filter: %v", got)
	}
	if got := FilterSessions(list, "ALPHA 修复"); len(got) != 1 {
		t.Fatalf("multi-term case-insensitive: %v", got)
	}
	if got := FilterSessions(list, "nothing"); len(got) != 0 {
		t.Fatalf("no match: %v", got)
	}
	if got := FilterSessions(list, "  "); len(got) != 2 {
		t.Fatalf("blank keeps all: %v", got)
	}
}

func TestGroupByProject(t *testing.T) {
	now := time.Now()
	projects := []app.Project{{ID: "p1", Path: "/w/one"}, {ID: "p2", Path: "/w/two"}}
	sessions := []app.Session{
		{ID: "s1", ProjectID: "p1", UpdatedAt: now.Add(-time.Minute)},
		{ID: "s2", ProjectID: "p1", UpdatedAt: now},
		{ID: "s3", ProjectID: "ghost", UpdatedAt: now},
	}
	groups := GroupByProject(projects, sessions)
	if len(groups) != 3 || groups[0].Project.ID != "p1" || groups[0].Sessions[0].ID != "s2" {
		t.Fatalf("groups: %+v", groups)
	}
	if groups[2].Project.Name != "其他会话" {
		t.Fatalf("orphan group: %+v", groups[2])
	}
}

func TestRelativeTime(t *testing.T) {
	now := time.Date(2026, 3, 10, 12, 0, 0, 0, time.Local)
	cases := map[time.Time]string{
		now.Add(-20 * time.Second):                    "刚刚",
		now.Add(-5 * time.Minute):                     "5 分钟前",
		now.Add(-3 * time.Hour):                       "3 小时前",
		now.Add(-30 * time.Hour):                      "昨天",
		now.Add(-4 * 24 * time.Hour):                  "4 天前",
		time.Date(2026, 1, 2, 0, 0, 0, 0, time.Local): "1月2日",
	}
	for at, want := range cases {
		if got := RelativeTime(now, at); got != want {
			t.Fatalf("%v: want %q got %q", at, want, got)
		}
	}
}

func TestBlocks(t *testing.T) {
	src := "先看代码：\n```go\nfmt.Println(1)\n\nfmt.Println(2)\n```\n然后运行。\n```sh\ngo test ./...\n"
	got := Blocks(src)
	if len(got) != 4 {
		t.Fatalf("blocks: %+v", got)
	}
	if got[0].Code || got[0].Text != "先看代码：" {
		t.Fatalf("prose 0: %+v", got[0])
	}
	if !got[1].Code || got[1].Language != "go" || got[1].Text != "fmt.Println(1)\n\nfmt.Println(2)" {
		t.Fatalf("code 1: %+v", got[1])
	}
	if got[2].Code || got[2].Text != "然后运行。" {
		t.Fatalf("prose 2: %+v", got[2])
	}
	if !got[3].Code || got[3].Language != "sh" || got[3].Text != "go test ./...\n" {
		t.Fatalf("unterminated fence should stay code: %+v", got[3])
	}
	if got := Blocks("   "); len(got) != 0 {
		t.Fatalf("blank: %+v", got)
	}
}

func TestLabels(t *testing.T) {
	if ThinkingLabel("xhigh") != "极高" || PermissionLabel("workspace-write") != "工作区可写" {
		t.Fatal("labels")
	}
	if RunBadge("working") != "运行中" || RunBadge("idle") != "" {
		t.Fatal("badges")
	}
	if ProjectName(`C:\Users\me\proj\`) != "proj" {
		t.Fatalf("project name: %q", ProjectName(`C:\Users\me\proj\`))
	}
	if line := ToolLine(app.Tool{Name: "bash", Detail: "ls\n -la"}); line != "bash · ls -la" {
		t.Fatalf("tool line: %q", line)
	}
}
