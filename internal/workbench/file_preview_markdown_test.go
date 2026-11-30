//go:build !js && !android && !ios

package workbench

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"example.com/pideck/assets"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/nsgotest"
	"github.com/nsgo-dev/nsgo/ui"
)

func markdownPreviewFixture(t *testing.T, body string) (*app, *nsgotest.App, string) {
	t.Helper()
	t.Setenv("PIDECK_V2_HOME", t.TempDir())
	root := t.TempDir()
	dir := filepath.Join(root, "docs")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "README.md")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "picture.png"), assets.LogoPNG, 0o600); err != nil {
		t.Fatal(err)
	}
	var a *app
	screen := nsgotest.Start(t, func(cx *core.Scope) core.Node {
		a = newApp(cx)
		return core.View{Style: ui.FillRest, Children: []core.Node{a.paneView(), ui.Toasts{Toaster: a.toaster}}}
	}, nsgotest.Size(900, 550))
	t.Cleanup(a.closeDiag)
	screen.Post(func() {
		a.files.root.Set(root)
		a.openFilePreview(path, previewMarkdown)
	})
	screen.WaitFor("text:Preview contents", 5*time.Second)
	return a, screen, root
}

// Native Press targets the whole text row's center, which can be whitespace.
// These fixtures put each link at the start of its row; click its glyphs.
func pressMarkdownPreviewLink(screen *nsgotest.App, text string) {
	selector := "text:" + text
	row := screen.Find(selector)
	screen.PressAt(selector, core.Point{X: 5, Y: row.Frame.Size.Height / 2})
}

func markdownPreviewTextVisible(screen *nsgotest.App, text string, index int) bool {
	matches := screen.Query("text:" + text)
	if len(matches) <= index {
		return false
	}
	target := matches[index]
	for parent := target.Parent; parent != nil; parent = parent.Parent {
		if parent.Kind == nsgotest.KindScroll {
			frame, viewport := target.WindowFrame(), parent.WindowFrame()
			return frame.Origin.Y >= viewport.Origin.Y && frame.Origin.Y+frame.Size.Height <= viewport.Origin.Y+viewport.Size.Height
		}
	}
	return false
}

func TestMarkdownPreviewLinkTargets(t *testing.T) {
	source := filepath.Join(t.TempDir(), "docs", "README.md")
	cases := []struct {
		name, raw string
		want      previewLink
		valid     bool
	}{
		{"relative document", "../guide%20one.md#target-topic", previewLink{path: filepath.Join(filepath.Dir(filepath.Dir(source)), "guide one.md"), anchor: "target-topic", relative: true}, true},
		{"source line", "./source.go#L12", previewLink{path: filepath.Join(filepath.Dir(source), "source.go"), line: 12, relative: true}, true},
		{"encoded anchor", "README.md#%E4%B8%AD%E6%96%87", previewLink{path: source, anchor: "中文", relative: true}, true},
		{"file URL", fileURL(source) + "#topic", previewLink{path: source, anchor: "topic"}, true},
		{"absolute file", source + "#topic", previewLink{path: source, anchor: "topic"}, true},
		{"website", "https://example.com/docs?q=1#part", previewLink{external: "https://example.com/docs?q=1#part"}, true},
		{"mail", "mailto:reader@example.com", previewLink{external: "mailto:reader@example.com"}, true},
		{"unsupported scheme", "unknown-preview:document", previewLink{}, false},
		{"remote file URL", "file://server/share/readme.md", previewLink{}, false},
		{"network path", "//server/share/readme.md", previewLink{}, false},
		{"credentials", "https://reader@example.com/docs", previewLink{}, false},
		{"encoded control", "guide%0Aone.md", previewLink{}, false},
		{"bad escape", "guide%zz.md", previewLink{}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, ok := previewLinkTarget(c.raw, source)
			if ok != c.valid || ok && got != c.want {
				t.Fatalf("previewLinkTarget(%q) = %#v, %v; want %#v, %v", c.raw, got, ok, c.want, c.valid)
			}
		})
	}
}

func TestMarkdownPreviewRelativeFileLink(t *testing.T) {
	a, screen, root := markdownPreviewFixture(t, "# Preview contents\n\n[Open guide](../guide%20one.md#target-topic)")
	guide := filepath.Join(root, "guide one.md")
	body := "# Guide contents\n\n" + strings.Repeat("A long introductory paragraph.\n\n", 35) +
		"## Target topic\n\n" + strings.Repeat("More detail below the target.\n\n", 20)
	if err := os.WriteFile(guide, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	pressMarkdownPreviewLink(screen, "Open guide")
	screen.WaitFor("text:Target topic", 5*time.Second)
	screen.WaitUntil(5*time.Second, func() bool { return markdownPreviewTextVisible(screen, "Target topic", 0) })
	if got := a.preview.GetUntracked().path; got != guide {
		t.Fatalf("preview path = %q, want %q", got, guide)
	}
	if len(screen.OpenedURLs) != 0 {
		t.Fatalf("relative file link opened externally: %q", screen.OpenedURLs)
	}
}

func TestMarkdownPreviewHeadingLink(t *testing.T) {
	body := "# Preview contents\n\n[Jump to repeated heading](#repeat-1)\n\n## Repeat\n\n" +
		strings.Repeat("Paragraph between the repeated headings.\n\n", 35) +
		"## Repeat\n\n[Back to top](#)\n\n" + strings.Repeat("Detail after the second heading.\n\n", 20)
	_, screen, _ := markdownPreviewFixture(t, body)
	if markdownPreviewTextVisible(screen, "Repeat", 1) {
		t.Fatal("the target heading is already visible before clicking")
	}
	pressMarkdownPreviewLink(screen, "Jump to repeated heading")
	screen.WaitUntil(5*time.Second, func() bool { return markdownPreviewTextVisible(screen, "Repeat", 1) })
	pressMarkdownPreviewLink(screen, "Back to top")
	screen.WaitUntil(5*time.Second, func() bool { return markdownPreviewTextVisible(screen, "Preview contents", 0) })
}

func TestMarkdownPreviewFootnoteLink(t *testing.T) {
	body := "# Preview contents\n\n[^sample]\n\n" + strings.Repeat("Paragraph before the note.\n\n", 35) +
		"[^sample]: Footnote content."
	_, screen, _ := markdownPreviewFixture(t, body)
	if markdownPreviewTextVisible(screen, "Footnote content.", 0) {
		t.Fatal("the footnote is already visible before clicking")
	}
	pressMarkdownPreviewLink(screen, "[1]")
	screen.WaitUntil(5*time.Second, func() bool { return markdownPreviewTextVisible(screen, "Footnote content.", 0) })
}

func TestMarkdownPreviewImagePress(t *testing.T) {
	a, screen, root := markdownPreviewFixture(t, "# Preview contents\n\n![Preview picture](picture.png)")
	path := filepath.Join(root, "docs", "picture.png")
	if nsgotest.Target() == "" {
		screen.Load("label:Preview picture", core.Size{Width: 80, Height: 80})
	} else {
		screen.WaitUntil(5*time.Second, func() bool {
			pictures := screen.Query("label:Preview picture")
			return len(pictures) == 1 && pictures[0].Frame.Size.Height > 0
		})
	}
	screen.Press("label:Preview picture")
	screen.WaitFor("id:image-preview", 5*time.Second)
	if p := a.preview.GetUntracked(); p.path != path || p.kind != previewImage {
		t.Fatalf("picture preview = %#v", p)
	}
}

func TestMarkdownPreviewExternalLinksAndCodeCopy(t *testing.T) {
	if nsgotest.Target() != "" {
		t.Skip("external URL and clipboard assertions use the headless platform")
	}
	const target = "https://example.com/docs?q=1#part"
	body := "# Preview contents\n\n[Open website](" + target + ")\n\n" +
		"[Unsupported scheme](unknown-preview:document)\n\n```go\nfmt.Println(42)\n```"
	_, screen, _ := markdownPreviewFixture(t, body)
	pressMarkdownPreviewLink(screen, "Open website")
	if got := strings.Join(screen.OpenedURLs, "|"); got != target {
		t.Fatalf("opened URLs = %q, want %q", got, target)
	}
	pressMarkdownPreviewLink(screen, "Unsupported scheme")
	if len(screen.OpenedURLs) != 1 {
		t.Fatalf("unsupported scheme opened externally: %q", screen.OpenedURLs)
	}
	screen.Press("role:button 复制")
	if got := screen.Clipboard; strings.TrimSpace(got) != "fmt.Println(42)" {
		t.Fatalf("copied code = %q", got)
	}
}

func TestMarkdownPreviewRejectsRelativeEscape(t *testing.T) {
	a, screen, root := markdownPreviewFixture(t, "# Preview contents\n\n[Outside workspace](../../outside.md)")
	outside := filepath.Join(filepath.Dir(root), "outside.md")
	if err := os.WriteFile(outside, []byte("# Outside workspace"), 0o600); err != nil {
		t.Fatal(err)
	}
	before := a.preview.GetUntracked()
	pressMarkdownPreviewLink(screen, "Outside workspace")
	screen.WaitFor("text:无法读取文件", 5*time.Second)
	if got := a.preview.GetUntracked(); got != before {
		t.Fatalf("escaping link replaced the preview: %#v", got)
	}
}
