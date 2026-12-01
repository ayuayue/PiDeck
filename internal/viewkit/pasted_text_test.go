package viewkit

import (
	"reflect"
	"strings"
	"testing"
)

func TestPastedTextPromptRoundTrip(t *testing.T) {
	files := []PastedText{
		{Name: "paste-你好.md", Text: "  第一行\r\n第二行\n"},
		{Name: `name "quoted".md`, Text: "内容里也可以出现" + pastedTextEnd + "以及" + PastedTextPrompt("inner.md", "内层文字")},
	}
	prompt := "请比较附件\n\n" + PastedTextPrompt(files[0].Name, files[0].Text) + "\n\n" + PastedTextPrompt(files[1].Name, files[1].Text)
	text, got := SplitPastedTextPrompt(prompt)
	if text != "请比较附件" || !reflect.DeepEqual(got, files) {
		t.Fatalf("split = %q, %+v; want the typed text and unchanged files", text, got)
	}
	for _, file := range files {
		if !strings.Contains(prompt, file.Text) {
			t.Fatalf("model prompt changed the contents of %q", file.Name)
		}
	}
	text, got = SplitPastedTextPrompt(PastedTextPrompt(files[0].Name, files[0].Text))
	if text != "" || !reflect.DeepEqual(got, files[:1]) {
		t.Fatalf("file-only prompt = %q, %+v", text, got)
	}
}

func TestPastedTextPromptMalformedStaysVisible(t *testing.T) {
	valid := PastedTextPrompt("paste.md", "原文")
	for _, prompt := range []string{
		"旧会话的正文\n\n没有附件标记",
		valid[:len(valid)-1],
		strings.Replace(valid, `"bytes":6`, `"bytes":7`, 1),
		strings.Replace(valid, `"bytes":6`, `"bytes":-1`, 1),
		strings.Replace(valid, `"bytes":6`, `"bytes":9223372036854775807`, 1),
		strings.Replace(valid, `"name":"paste.md"`, `"name":""`, 1),
		"行内示例：" + valid,
		pastedTextStart + strings.Repeat("x", 1025) + pastedTextHeaderEnd + "原文" + pastedTextEnd,
	} {
		text, files := SplitPastedTextPrompt(prompt)
		if text != prompt || len(files) != 0 {
			t.Errorf("malformed/ordinary message was hidden: text=%q, files=%+v", text, files)
		}
	}
}
