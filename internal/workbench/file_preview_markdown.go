//go:build !js && !android && !ios

package workbench

import (
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"example.com/pideck/internal/viewkit"
	"github.com/nsgo-dev/nsgo/base/textview"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/ui"
)

// markdownPreview keeps document navigation relative to the file being read.
func (a *app) markdownPreview(cx *core.Scope, p *filePreview) core.Node {
	body := resolvePreviewImages(p.text, filepath.Dir(p.path))
	doc := textview.Parse(body)
	anchors := make(map[string]*core.Ref)
	previewHeadingAnchors(doc.Blocks, anchors)
	for i := range doc.Footnotes {
		note := &doc.Footnotes[i]
		previewHeadingAnchors(note.Children, anchors)
		if len(note.Children) > 0 {
			if paragraph, ok := note.Children[0].(textview.Paragraph); ok {
				paragraph.Content = append([]textview.Inline{previewAnchor("footnote-"+note.Label, anchors)}, paragraph.Content...)
				note.Children[0] = paragraph
			}
		}
	}
	var scroll core.Ref
	reveal := func(anchor string) {
		if anchor == "" {
			scroll.ScrollTo(core.Point{}, false)
		} else if ref := anchors[anchor]; ref != nil {
			ref.Reveal(core.RevealOptions{Margin: core.Edges{Top: viewkit.PanelInset}})
		}
	}
	behavior := viewkit.MarkdownBehavior{
		Document: func(string) textview.Document { return doc },
		Span: func(n textview.Custom) core.Span {
			if ref, ok := n.Data.(*core.Ref); n.Name == "pideck-preview-anchor" && ok {
				return core.Span{Style: core.Style{VerticalAlign: core.VerticalAlignTextTop},
					Attachment: core.View{Ref: ref, Style: core.Style{Width: core.Pt(0), Height: core.Pt(0)}}}
			}
			return core.Span{Content: n.Text}
		},
		OnLinkPress: func(e textview.LinkPressEvent) {
			if strings.HasPrefix(e.URL, "#") {
				if anchor, err := url.PathUnescape(e.URL[1:]); err == nil {
					reveal(anchor)
				}
				return
			}
			a.openPreviewReference(p, e.URL)
		},
		OnImagePress: func(image textview.Image) { a.openPreviewReference(p, image.Src) },
	}
	initialRevealed := false
	return core.Scroll{Ref: &scroll, TestID: "markdown-preview-scroll", Style: ui.FillRest, Children: []core.Node{
		core.View{Style: core.Style{Padding: core.Symmetric(14, 18), Width: core.Pct(100)},
			OnLayout: func(core.Bounds) {
				if !initialRevealed && p.anchor != "" {
					initialRevealed = true
					reveal(p.anchor)
				}
			}, Children: []core.Node{
				viewkit.MarkdownLive(nil, func() string { return body }, nil, 14, 21, core.Style{}, nil, behavior),
			}},
	}}
}

// Invisible inline attachments give headings scroll targets without splitting
// the document, so selection, footnotes and code actions keep their owners.
func previewAnchor(anchor string, refs map[string]*core.Ref) textview.Custom {
	ref := new(core.Ref)
	refs[anchor] = ref
	return textview.Custom{Name: "pideck-preview-anchor", Data: ref}
}

func previewHeadingAnchors(blocks []textview.Block, refs map[string]*core.Ref) {
	for i, block := range blocks {
		switch n := block.(type) {
		case textview.Heading:
			n.Content = append([]textview.Inline{previewAnchor(n.Anchor, refs)}, n.Content...)
			blocks[i] = n
		case textview.Blockquote:
			previewHeadingAnchors(n.Children, refs)
		case textview.List:
			for _, item := range n.Items {
				previewHeadingAnchors(item.Children, refs)
			}
		case textview.Details:
			previewHeadingAnchors(n.Children, refs)
		}
	}
}

type previewLink struct {
	path, external, anchor string
	line                   int
	relative               bool
}

func previewLinkTarget(raw, source string) (previewLink, bool) {
	if raw == "" || len(raw) > 4096 || strings.ContainsAny(raw, "\x00\r\n\t") {
		return previewLink{}, false
	}
	path, anchor := raw, ""
	// A Windows drive letter is a file path, not a URL scheme.
	if !(len(raw) > 2 && raw[1] == ':' && (raw[2] == '\\' || raw[2] == '/')) {
		u, err := url.Parse(raw)
		if err != nil || u.User != nil {
			return previewLink{}, false
		}
		anchor = u.Fragment
		switch strings.ToLower(u.Scheme) {
		case "http", "https":
			external, ok := chatWebURL(raw)
			return previewLink{external: external}, ok
		case "mailto":
			return previewLink{external: raw}, u.Opaque != "" && !strings.ContainsAny(u.Opaque+u.RawQuery, "\x00\r\n\t")
		case "file":
			if u.Host != "" && !strings.EqualFold(u.Host, "localhost") {
				return previewLink{}, false
			}
			u.Fragment, u.RawFragment = "", ""
			path, err = droppedFilePath(u.String())
			if err != nil {
				return previewLink{}, false
			}
		case "":
			if u.Host != "" {
				return previewLink{}, false
			}
			path = u.Path
		default:
			return previewLink{}, false
		}
	} else if i := strings.IndexByte(path, '#'); i >= 0 {
		var err error
		anchor, err = url.PathUnescape(path[i+1:])
		if err != nil {
			return previewLink{}, false
		}
		path = path[:i]
	}
	if path == "" {
		path = source
	}
	ref, ok := chatFileReference(path, nil, true)
	if !ok {
		return previewLink{}, false
	}
	if anchor != "" {
		if _, line := chatFileLocation("file#" + anchor); line > 0 {
			ref.line, anchor = line, ""
		}
	}
	relative := !filepath.IsAbs(ref.target)
	if relative {
		ref.target = filepath.Join(filepath.Dir(source), filepath.FromSlash(ref.target))
	}
	return previewLink{path: filepath.Clean(ref.target), line: ref.line, anchor: anchor, relative: relative}, true
}

func (a *app) openPreviewReference(p *filePreview, raw string) {
	link, ok := previewLinkTarget(raw, p.path)
	if !ok {
		return
	}
	if link.external != "" {
		a.cx.OpenURL(link.external, nil)
		return
	}
	root := a.files.root.GetUntracked()
	if _, inside := toolFileRelative(root, p.path); !inside {
		root = filepath.Dir(p.path)
	}
	a.editor.navigation++
	navigation, pane := a.editor.navigation, a.activePane.GetUntracked()
	go func() {
		path, err := filepath.EvalSymlinks(link.path)
		if err == nil && link.relative {
			base, baseErr := filepath.EvalSymlinks(root)
			if baseErr != nil {
				err = baseErr
			} else if _, inside := toolFileRelative(base, path); !inside {
				err = os.ErrPermission
			}
		}
		if err == nil {
			var info os.FileInfo
			info, err = os.Stat(path)
			if err == nil && !info.Mode().IsRegular() {
				err = os.ErrInvalid
			}
		}
		a.cx.Post(func() {
			if a.preview.GetUntracked() != p || a.editor.navigation != navigation || a.activePane.GetUntracked() != pane {
				return
			}
			if err != nil {
				a.toast(ui.ToastError, "无法读取文件", filepath.Base(link.path))
				return
			}
			if filePreviewKind(path) == previewMarkdown && link.line == 0 {
				a.openFilePreviewAt(path, previewMarkdown, link.anchor)
			} else {
				a.openFileAt(root, path, link.line)
			}
		})
	}()
}
