// Package brands draws the mark of the AI provider, model or agent behind a
// name, so a list of names reads as a list of brands. It also holds the
// marks of the editors the app opens files with, for the menu that picks
// one.
//
// The marks are variants of the AI Logo collection, copied unmodified into
// svg/. CodeBuddy keeps its original gradient and white silhouette; monochrome
// marks use their representative brand color or inherit the row's color. A name the
// set does not know draws nothing, which keeps a row's alignment whether or
// not its brand is known.
//
// The names come from outside the app — pi's provider ids, ACP preset ids, a
// model's own id — so lookup is aliases first, then an exact file, then a
// family prefix. See LICENSE and NOTICE.md: the marks are MIT-licensed
// trademarks of their owners, used only to identify them.
package brands

import (
	"embed"
	"strings"
	"sync"

	"github.com/nsgo-dev/nsgo/core"
)

//go:embed svg
var files embed.FS

// marks caches a parse, a miss included: a name costs one file read in the
// life of the process, not one per row.
var marks sync.Map // map[string]*core.SVG, nil for a name with no file

// aliases are the names the set files under another mark: what providers and
// CLIs call themselves, and the vendor behind a family.
var aliases = map[string]string{
	"google":            "gemini",   // pi's Google provider
	"google-vertex":     "vertexai", // its Vertex sibling
	"amazon-bedrock":    "bedrock",
	"github-copilot":    "copilot",
	"copilot-cli":       "copilot",
	"vercel-ai-gateway": "vercel",
	"claude-agent":      "claudecode",
	"codex-cli":         "codex",
	"codex-native":      "codex",
	"antigravity":       "gemini",
	"cursor-agent":      "cursor",
	"cline-cli":         "cline",
	"kilo":              "kilocode",
	"qoder-cn":          "qoder",
	"dsh":               "deepseek", // DeepSeek's ACP harness
	"mimo":              "xiaomimimo",
	"chatglm":           "zhipu",
	"bigmodel":          "zhipu",
	"glm":               "zai",
	"tencent":           "tencentcloud",
	"lm-studio":         "lmstudio",
	"meta-llama":        "meta",
	"ant":               "antgroup",
}

// brandColors carries the primary color associated with each mark. The source
// SVGs are single-color silhouettes, so tinting preserves their shape while
// separating agent identities from the theme's neutral UI colors.
var brandColors = map[string]uint32{
	"antgroup":         0x1677ff,
	"anthropic":        0xd97757,
	"azure":            0x0078d4,
	"baidu":            0x2932e1,
	"baseten":          0x5b59ed,
	"bedrock":          0xff9900,
	"cerebras":         0xe34e4e,
	"claude":           0xd97757,
	"claudecode":       0xd97757,
	"cline":            0x22a06b,
	"cloudflare":       0xf38020,
	"codex":            0x10a37f,
	"copilot":          0x8a4fff,
	"cursor":           0x536471,
	"deepseek":         0x4d6bfe,
	"doubao":           0x4e6ef2,
	"fireworks":        0xf56a44,
	"gemini":           0x4285f4,
	"geminicli":        0x4285f4,
	"gemma":            0x4285f4,
	"github":           0x6e40c9,
	"goland":           0x7c3aed,
	"grok":             0x111827,
	"groq":             0xf55036,
	"huggingface":      0xff9d00,
	"intellijidea":     0xfe315d,
	"kilocode":         0x1687ff,
	"kimi":             0x5f63f2,
	"lmstudio":         0x7c3aed,
	"meta":             0x0866ff,
	"minimax":          0xef6a3a,
	"mistral":          0xf7b500,
	"moonshot":         0x1868db,
	"nvidia":           0x76b900,
	"ollama":           0x536471,
	"openai":           0x10a37f,
	"opencode":         0xf97316,
	"openrouter":       0x6366f1,
	"ppio":             0x4a90e2,
	"pycharm":          0x21d789,
	"qoder":            0x7657d5,
	"qwen":             0x615ced,
	"sublimetext":      0xff9800,
	"tencentcloud":     0x00a4ff,
	"together":         0x475569,
	"vercel":           0x536471,
	"vertexai":         0x4285f4,
	"visualstudiocode": 0x007acc,
	"webstorm":         0x07c3f2,
	"windsurf":         0x00a9b7,
	"xai":              0x111827,
	"xiaomi":           0xff6900,
	"xiaomimimo":       0x1688f2,
	"zai":              0x4d6bfe,
	"zedindustries":    0x0876ff,
	"zhipu":            0x2b5ce6,
}

// prefixes resolve the ids a provider suffixes for its own plans and regions,
// such as "qwen-token-plan-cn" or "zai-coding-cn".
var prefixes = []struct{ prefix, mark string }{
	{"qwen", "qwen"},
	{"zai", "zai"},
	{"moonshotai", "moonshot"},
	{"kimi", "kimi"},
	{"minimax", "minimax"},
	{"xiaomi", "xiaomi"},
	{"cloudflare", "cloudflare"},
	{"opencode", "opencode"},
	{"vertex", "vertexai"},
}

// families are the model names whose mark is their maker's however the model
// is routed: a Claude model is Claude's under any reseller.
var families = []struct{ prefix, mark string }{
	{"claude", "claude"},
	{"sonnet", "claude"},
	{"opus", "claude"},
	{"haiku", "claude"},
	{"gpt", "openai"},
	{"chatgpt", "openai"},
	{"codex", "codex"},
	{"o1", "openai"},
	{"o3", "openai"},
	{"o4", "openai"},
	{"gemini", "gemini"},
	{"gemma", "gemma"},
	{"deepseek", "deepseek"},
	{"qwen", "qwen"},
	{"qwq", "qwen"},
	{"kimi", "kimi"},
	{"moonshot", "moonshot"},
	{"glm", "zai"},
	{"grok", "xai"},
	{"mistral", "mistral"},
	{"codestral", "mistral"},
	{"devstral", "mistral"},
	{"magistral", "mistral"},
	{"ministral", "mistral"},
	{"llama", "meta"},
	{"nemotron", "nvidia"},
	{"minimax", "minimax"},
	{"doubao", "doubao"},
	{"ernie", "baidu"},
	{"mimo", "xiaomimimo"},
}

// ID is the mark that stands for hint — a provider id, an ACP preset id, a
// vendor's name — with the aliases above resolved. It is "" when the set has
// no mark for it, which callers treat as "draw nothing".
func ID(hint string) string {
	name := strings.ToLower(strings.TrimSpace(hint))
	if name == "" {
		return ""
	}
	if mark, ok := aliases[name]; ok {
		return mark
	}
	if slug(name) && lookup(name) != nil {
		return name
	}
	for _, item := range prefixes {
		if strings.HasPrefix(name, item.prefix) && lookup(item.mark) != nil {
			return item.mark
		}
	}
	return ""
}

// Model is the mark that stands for a model: its family first, so a
// "claude-sonnet-4" answers with Claude's mark however it is routed, then its
// provider's. It is "" when neither is known.
func Model(model, provider string) string {
	name := strings.ToLower(strings.TrimSpace(model))
	if i := strings.LastIndexByte(name, '/'); i >= 0 {
		name = name[i+1:]
	}
	for _, item := range families {
		if strings.HasPrefix(name, item.prefix) && lookup(item.mark) != nil {
			return item.mark
		}
	}
	return ID(provider)
}

// SVG is the mark hint resolves to as a drawing, or nil when the set has
// none: a caller that puts it in its own row keeps the row's alignment.
func SVG(hint string) *core.SVG { return lookup(ID(hint)) }

// Mark draws the mark hint resolves to, size points square, preserving authored
// colors and using the brand color or tint for currentColor, or nothing when
// the set has no such mark.
func Mark(hint string, size core.Points, tint func() core.Color) core.Node {
	id := ID(hint)
	svg := lookup(id)
	if svg == nil {
		return nil
	}
	color := brandTint(id, tint)
	return core.Icon{SVG: svg, Style: core.Style{Width: core.Pt(size), Height: core.Pt(size)},
		StyleFunc: func() core.Style { return core.Style{Color: color()} }}
}

func brandTint(id string, tint func() core.Color) func() core.Color {
	if brandColor, ok := brandColors[id]; ok {
		return func() core.Color { return core.RGB(brandColor) }
	}
	return tint
}

// lookup parses one mark file, once. A missing or unparsable file is nil: a
// mark the collection does not draw is a row without a picture, not an error
// the app has to handle while rendering.
func lookup(id string) *core.SVG {
	if value, ok := marks.Load(id); ok {
		return value.(*core.SVG)
	}
	var svg *core.SVG
	if slug(id) {
		if data, err := files.ReadFile("svg/" + id + ".svg"); err == nil {
			svg, _ = core.ParseSVG(data)
		}
	}
	actual, _ := marks.LoadOrStore(id, svg)
	return actual.(*core.SVG)
}

// slug guards the file name: the embedded tree holds nothing else, and an id
// from outside the app may not reach past it.
func slug(id string) bool {
	if id == "" {
		return false
	}
	for _, r := range id {
		if r != '-' && (r < 'a' || r > 'z') && (r < '0' || r > '9') {
			return false
		}
	}
	return true
}
