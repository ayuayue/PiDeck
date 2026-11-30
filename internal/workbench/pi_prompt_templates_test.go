//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPiPromptTemplateCreatePreservesExistingFiles(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	body := "Review $ARGUMENTS\nKeep $1 intact."
	path, err := createPiPromptTemplate("team-review", "Review:\nchanges", body)
	if err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	list := readPiPromptTemplates()
	if len(list) != 1 || list[0].Name != "team-review" || list[0].Description != "Review:\nchanges" || list[0].Body != body {
		t.Fatalf("saved template = %+v", list)
	}
	if _, err := createPiPromptTemplate("team-review", "replacement", "replacement"); err == nil {
		t.Fatal("duplicate template was overwritten")
	}
	after, err := os.ReadFile(path)
	if err != nil || string(after) != string(original) {
		t.Fatalf("existing template changed: %q, %v", after, err)
	}
	for _, name := range []string{"", "../outside", "..", "a/b", "a\\b", "-option", strings.Repeat("x", 81)} {
		if _, err := createPiPromptTemplate(name, "", "body"); err == nil {
			t.Fatalf("unsafe name %q was accepted", name)
		}
	}
	if _, err := createPiPromptTemplate("empty", "", " \n"); err == nil {
		t.Fatal("empty body was accepted")
	}
	if _, err := createPiPromptTemplate("large", "", strings.Repeat("x", (512<<10)+1)); err == nil {
		t.Fatal("oversized body was accepted")
	}
	entries, err := os.ReadDir(filepath.Join(dir, "prompts"))
	if err != nil || len(entries) != 1 {
		t.Fatalf("temporary or rejected files remain: %+v, %v", entries, err)
	}
}

func TestPiPromptTemplateReaderSkipsHiddenAndOversizedFiles(t *testing.T) {
	dir := t.TempDir()
	for path, body := range map[string]string{
		"nested/review.md": "\ufeff---\r\ndescription: Check changes\r\n---\r\n\r\nReview $1\r\n",
		".hidden/skip.md":  "not a template",
		"large.md":         strings.Repeat("x", (512<<10)+1),
		"empty.md":         "---\ndescription: empty\n---\n",
		"readme.txt":       "not a template",
	} {
		file := filepath.Join(dir, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	list := readPiPromptTemplatesAt(dir)
	if len(list) != 1 || list[0].Name != "nested/review" || list[0].Description != "Check changes" || list[0].Body != "Review $1" {
		t.Fatalf("read templates = %+v", list)
	}
}

func TestResourcePromptDialogCreatesTemplate(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PIDECK_V2_PI_CONFIG", dir)
	screen, _ := settingsToolsFixture(t, "resources", false)
	screen.Press("id:resource-tab-prompts")
	screen.Press("id:resource-prompt-new")
	screen.WaitFor("id:resource-prompt-name", 5*time.Second)
	screen.Type("id:resource-prompt-name", "my-review")
	screen.Type("id:resource-prompt-description", "Review changes")
	screen.Type("id:resource-prompt-body", "Review $ARGUMENTS carefully.")
	screen.Press("id:resource-prompt-save")
	screen.WaitForGone("id:resource-prompt-dialog", 5*time.Second)
	screen.WaitFor("id:resource-prompt-my-review", 5*time.Second)
	screen.Press("id:resource-prompt-my-review-select")
	screen.WaitFor("id:resource-prompt-edit-my-review", 5*time.Second)
	list := readPiPromptTemplates()
	if len(list) != 1 || list[0].Body != "Review $ARGUMENTS carefully." {
		t.Fatalf("template after save = %+v", list)
	}
}

func TestResourcePromptDialogKeepsInvalidInputAndBusyForm(t *testing.T) {
	t.Setenv("PIDECK_V2_PI_CONFIG", t.TempDir())
	screen, a := settingsToolsFixture(t, "resources", false)
	screen.Press("id:resource-tab-prompts")
	screen.Press("id:resource-prompt-new")
	screen.Type("id:resource-prompt-name", "../escape")
	screen.Type("id:resource-prompt-body", "keep this draft")
	screen.Press("id:resource-prompt-save")
	screen.WaitUntil(5*time.Second, func() bool { return a.resourceBrowser().promptErr.GetUntracked() != "" })
	if !screen.Exists("id:resource-prompt-dialog") || a.resourceBrowser().promptBody.GetUntracked() != "keep this draft" {
		t.Fatal("invalid save lost the prompt draft")
	}
	screen.Post(func() { a.resourceBrowser().promptBusy.Set(true) })
	screen.Settle()
	screen.Key("Escape")
	if !a.resourceBrowser().promptNew.GetUntracked() {
		t.Fatal("Escape dismissed an in-flight save")
	}
	screen.Post(func() { a.resourceBrowser().promptBusy.Set(false) })
	screen.Settle()
	screen.Press("id:resource-prompt-cancel")
	screen.WaitForGone("id:resource-prompt-dialog", 5*time.Second)
}
