//go:build !js && !android && !ios

package workbench

// The pi settings catalog mirrors the user-facing settings schema shipped by
// the installed pi. It is deliberately data-driven: the page can show the
// complete stable schema without growing a second hand-written config model.

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"strconv"
	"strings"
)

type piSettingKind uint8

const (
	piSettingBool piSettingKind = iota
	piSettingSelect
	piSettingNumber
	piSettingText
	piSettingLines
	piSettingJSON
	piSettingUnion
)

type piSettingChoice struct {
	Key   string
	Value any
	Label string
}

type piSettingSpec struct {
	Path        string
	Group       string
	Label       string
	Help        string
	Kind        piSettingKind
	Default     any
	DefaultText string
	Choices     []piSettingChoice
	Minimum     float64
	Maximum     float64
	Materialize bool
	Deprecated  bool
}

func piChoice(key, label string, value any) piSettingChoice {
	return piSettingChoice{Key: key, Label: label, Value: value}
}

func piBool(path, group, label, help string, value bool) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingBool, Default: value, Materialize: true}
}

func piSelect(path, group, label, help string, value any, choices ...piSettingChoice) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingSelect, Default: value, Choices: choices, Materialize: true}
}

func piNumber(path, group, label, help string, value any) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingNumber, Default: value, Materialize: true}
}

func piText(path, group, label, help, defaultText string, value any, materialize bool) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingText, Default: value, DefaultText: defaultText, Materialize: materialize}
}

func piLines(path, group, label, help string, value []string, materialize bool) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingLines, Default: value, Materialize: materialize}
}

func piJSON(path, group, label, help string, value any, materialize bool) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingJSON, Default: value, Materialize: materialize}
}

func piUnion(path, group, label, help, defaultText string, value any, materialize bool) piSettingSpec {
	return piSettingSpec{Path: path, Group: group, Label: label, Help: help, Kind: piSettingUnion, Default: value, DefaultText: defaultText, Materialize: materialize}
}

func piThinkingChoices() []piSettingChoice {
	return []piSettingChoice{
		piChoice("off", "关闭", "off"), piChoice("minimal", "极低", "minimal"),
		piChoice("low", "低", "low"), piChoice("medium", "中", "medium"),
		piChoice("high", "高", "high"), piChoice("xhigh", "极高（xhigh）", "xhigh"),
		piChoice("max", "最大", "max"),
	}
}

func piBoolChoices() []piSettingChoice {
	return []piSettingChoice{piChoice("auto", "自动", "auto"), piChoice("on", "启用", true), piChoice("off", "关闭", false)}
}

// piSettingSpecs follows pi's settings.md sections, not JSON nesting. The
// generated bookkeeping fields (deviceId, trackingId and changelog cursors)
// are intentionally omitted: users should not edit values pi owns itself.
func piSettingSpecs() []piSettingSpec {
	var out []piSettingSpec
	add := func(specs ...piSettingSpec) { out = append(out, specs...) }
	add(
		piText("defaultProvider", "模型与推理", "默认供应商", "新建 pi 会话时使用的供应商；留空由 pi 自动选择。", "自动选择", "", false),
		piText("defaultModel", "模型与推理", "默认模型", "新建 pi 会话时使用的模型 ID；留空由 pi 自动选择。", "自动选择", "", false),
		piSelect("defaultThinkingLevel", "模型与推理", "默认思考等级", "新建会话的推理投入；模型不支持的等级会由 pi 处理。", "medium", piThinkingChoices()...),
		piJSON("modelThinkingLevels", "模型与推理", "按模型设置思考等级", "按 provider/modelId 覆盖默认思考等级。每个键对应 off、minimal、low、medium、high、xhigh 或 max。", map[string]any{}, false),
		piJSON("thinkingBudgets", "模型与推理", "思考 Token 预算", "为 minimal、low、medium、high 设置自定义 Token 预算；通常留空即可。", map[string]any{}, false),
		piLines("enabledModels", "模型与推理", "允许使用的模型", "每行一个模型模式；留空表示允许所有可用模型。", []string{}, false),
		piBool("hideThinkingBlock", "模型与推理", "隐藏思考块", "隐藏 pi 终端记录中的思考内容，不影响本应用时间线。", false),
		piSelect("cacheWarming", "模型与推理", "提示缓存预热", "为支持的供应商预热提示缓存；预热会计入用量，可能产生费用。", "idle", piChoice("off", "关闭", "off"), piChoice("streaming", "仅运行中", "streaming"), piChoice("idle", "运行中及空闲", "idle")),
		piBool("notices.cacheMisses", "模型与推理", "提示缓存未命中提醒", "模型切换或空闲后发生较大缓存重计费时显示提醒。", false),
		piBool("notices.cacheWarming", "模型与推理", "显示缓存预热费用", "显示提示缓存预热请求的费用。", false),
		piBool("notices.compactionCosts", "模型与推理", "显示压缩费用", "显示上下文压缩和分支摘要的费用。", false),
		piBool("notices.reasoningDrops", "模型与推理", "推理内容丢失提醒", "供应商丢弃部分推理内容时显示提醒。", false),
	)
	add(
		piSelect("steeringMode", "交互与队列", "引导消息队列", "多个排队中的引导消息如何交付给 pi。", "one-at-a-time", piChoice("one-at-a-time", "逐条发送", "one-at-a-time"), piChoice("all", "一次发送全部", "all")),
		piSelect("followUpMode", "交互与队列", "追问消息队列", "多个排队中的追问消息如何交付给 pi。", "one-at-a-time", piChoice("one-at-a-time", "逐条发送", "one-at-a-time"), piChoice("all", "一次发送全部", "all")),
		piSelect("doubleEscapeAction", "交互与队列", "双击 Esc 动作", "编辑框为空时双击 Esc 执行的动作。", "tree", piChoice("tree", "打开会话树", "tree"), piChoice("fork", "创建分支", "fork"), piChoice("none", "不执行", "none")),
		piSelect("treeFilterMode", "交互与队列", "会话树初始筛选", "打开 /tree 时默认显示的消息范围。", "default", piChoice("default", "默认", "default"), piChoice("no-tools", "隐藏工具调用", "no-tools"), piChoice("user-only", "仅用户消息", "user-only"), piChoice("labeled-only", "仅带标签消息", "labeled-only"), piChoice("all", "全部消息", "all")),
		piText("externalEditor", "交互与队列", "外部编辑器", "快捷键打开外部编辑器时使用的命令；留空继承 VISUAL、EDITOR 或系统默认。", "VISUAL / EDITOR / 系统默认", "", false),
	)
	add(
		piLines("defaultTools", "工具与安全", "启动时启用的工具", "每行一个工具名；纯名称会替换默认列表，+name 添加，-name 移除。", []string{"read", "bash", "edit", "write"}, true),
		piSelect("defaultProjectTrust", "工具与安全", "项目安全信任", "未单独配置项目权限时的默认行为。", "ask", piChoice("ask", "每次询问", "ask"), piChoice("always", "始终信任", "always"), piChoice("never", "从不信任", "never")),
		piSelect("codemode.mode", "工具与安全", "Codemode 工作方式", "Codemode 工具与直接暴露工具的关系。", "on", piChoice("on", "直接工具仍可见", "on"), piChoice("only", "只通过 Codemode", "only")),
		piNumber("codemode.inlineBudget", "工具与安全", "Codemode 内联预算", "Codemode 描述可直接展示的工具声明预算，单位为估算 Token。", 3000),
	)
	add(
		piText("sessionDir", "会话与上下文", "会话目录", "pi 会话文件的存储目录；相对路径按工作目录解析。", "pi 默认会话目录", "", false),
		piSelect("sessionShareDestination", "会话与上下文", "分享目标", "使用 /share 分享会话时的目标服务。", "auto", piChoice("auto", "自动选择", "auto"), piChoice("gist", "GitHub Gist", "gist"), piChoice("radius", "Radius", "radius")),
		piBool("compaction.enabled", "会话与上下文", "自动压缩上下文", "上下文接近上限时总结较早的历史，腾出空间继续对话。", true),
		piNumber("compaction.reserveTokens", "会话与上下文", "压缩预留 Token", "剩余可用上下文低于此值时开始压缩；默认 16384。", 16384),
		piNumber("compaction.keepRecentTokens", "会话与上下文", "压缩保留最近 Token", "压缩时不总结的最近历史长度；默认 20000。", 20000),
		piJSON("compaction.modelOverrides", "会话与上下文", "按模型压缩覆盖", "按 provider/modelId 为 reserveTokens 和 keepRecentTokens 设置覆盖值。", map[string]any{}, false),
		piNumber("branchSummary.reserveTokens", "会话与上下文", "分支摘要预留 Token", "生成分支摘要时为提示词和回复预留的 Token。", 16384),
		piBool("branchSummary.skipPrompt", "会话与上下文", "跳过分支摘要询问", "创建分支时默认不询问是否生成摘要。", false),
	)
	add(
		piSelect("transport", "网络与重试", "网络传输方式", "供应商支持多种连接方式时的优先协议。", "auto", piChoice("auto", "自动", "auto"), piChoice("sse", "SSE", "sse"), piChoice("websocket", "WebSocket", "websocket"), piChoice("websocket-cached", "WebSocket（缓存）", "websocket-cached")),
		piText("httpProxy", "网络与重试", "pi 网络代理", "仅 pi 管理的 HTTP 请求使用的 HTTP_PROXY / HTTPS_PROXY；留空直连。", "不使用代理", "", false),
		piUnion("httpIdleTimeoutMs", "网络与重试", "HTTP 空闲超时", "HTTP 请求头或请求体的空闲超时，单位为毫秒；填 disabled 或 0 可关闭。", "300000 毫秒", 300000, true),
		piUnion("websocketConnectTimeoutMs", "网络与重试", "WebSocket 连接超时", "WebSocket 建立连接的超时时间，单位为毫秒；填 disabled 或 0 可关闭。", "15000 毫秒", 15000, true),
		piBool("retry.enabled", "网络与重试", "自动重试", "供应商暂时不可用、限流或服务端错误时自动重试。", true),
		piNumber("retry.maxRetries", "网络与重试", "最大重试次数", "自动重试的次数，不包含第一次请求；默认 3。", 3),
		piNumber("retry.baseDelayMs", "网络与重试", "重试初始等待", "指数退避的初始等待时间，单位为毫秒；默认 2000。", 2000),
		piNumber("retry.maxAgentDelayMs", "网络与重试", "重试最长等待", "单次自动重试允许的最长等待，单位为毫秒；默认 60000。", 60000),
		piUnion("retry.provider.timeoutMs", "网络与重试", "供应商请求超时", "单次供应商请求的超时时间，单位为毫秒；留空继承 HTTP 空闲超时。", "继承 HTTP 空闲超时", nil, false),
		piNumber("retry.provider.maxRetries", "网络与重试", "供应商层重试次数", "供应商 SDK 自己的重试次数；默认 0，通常不需要开启。", 0),
		piNumber("retry.provider.maxRetryDelayMs", "网络与重试", "供应商最长退避", "服务器要求等待时允许的最长延迟，单位为毫秒；填 0 不限制。", 60000),
	)
	add(
		piText("theme", "终端与显示", "pi 主题", "pi 终端使用的主题名；system 表示跟随终端配色。", "跟随终端配色", "system", true),
		piSelect("quietStartup", "终端与显示", "启动提示", "控制 pi 启动时显示的信息。", false, piChoice("false", "显示全部", false), piChoice("header", "仅显示标题", "header"), piChoice("true", "全部隐藏", true)),
		piSelect("tuiMode", "终端与显示", "终端界面模式", "pi 交互界面的窗口模式。", "fullscreen", piChoice("fullscreen", "全屏", "fullscreen"), piChoice("regular", "普通模式", "regular")),
		piSelect("fullscreenExitOutput", "终端与显示", "退出全屏后的输出", "退出全屏模式时打印的内容。", "transcript", piChoice("transcript", "输出完整记录", "transcript"), piChoice("resume-hint", "仅显示恢复提示", "resume-hint")),
		piSelect("fullscreenScrollbar", "终端与显示", "全屏滚动条", "全屏模式中的记录滚动条显示方式。", "auto", piChoice("auto", "自动", "auto"), piChoice("always", "始终显示", "always"), piChoice("hidden", "隐藏", "hidden")),
		piBool("fullscreenCopyOnSelect", "终端与显示", "选中时自动复制", "全屏模式中选择终端文字后自动复制。", true),
		piUnion("fullscreenWheelScrollLines", "终端与显示", "鼠标滚轮行数", "每次滚轮滚动的行数；填 auto 自动判断，也可填 1–100。", "auto", "auto", true),
		piNumber("editorPaddingX", "终端与显示", "输入框左右留白", "pi 终端输入框的水平留白，单位为字符格；范围 0–3。", 0),
		piSelect("outputPad", "终端与显示", "记录左右留白", "终端记录、工具输出和摘要的水平留白。", 1, piChoice("0", "无留白", 0), piChoice("1", "标准留白", 1)),
		piNumber("autocompleteMaxVisible", "终端与显示", "自动补全显示条数", "自动补全菜单同时显示的最大条目数，默认 5。", 5),
		piBool("showHardwareCursor", "终端与显示", "使用终端光标", "使用终端原生光标代替 pi 绘制的光标。", false),
		piBool("terminal.showImages", "终端与显示", "终端显示图片", "终端支持时显示行内图片。", true),
		piNumber("terminal.imageWidthCells", "终端与显示", "行内图片宽度", "行内图片的首选宽度，单位为终端字符格；默认 60。", 60),
		piBool("terminal.clearOnShrink", "终端与显示", "内容缩短时清屏", "渲染内容变短时清理空出的终端行。", false),
		piBool("terminal.showTerminalProgress", "终端与显示", "显示终端进度", "在终端标签中显示 OSC 9;4 进度指示。", false),
		piSelect("terminal.hyperlinks", "终端与显示", "终端链接识别", "控制 OSC 8 超链接识别。", "auto", piBoolChoices()...),
		piSelect("terminal.images", "终端与显示", "终端图片协议", "覆盖行内图片协议的自动检测。", "auto", piChoice("auto", "自动", "auto"), piChoice("kitty", "Kitty", "kitty"), piChoice("iterm2", "iTerm2", "iterm2"), piChoice("false", "关闭", false)),
		piSelect("terminal.trueColor", "终端与显示", "真彩色", "覆盖终端真彩色能力的自动检测。", "auto", piBoolChoices()...),
		piText("markdown.codeBlockIndent", "终端与显示", "代码块缩进", "渲染 Markdown 代码块时使用的前缀，默认是两个空格。", "两个空格", "  ", true),
		piSelect("markdown.mermaid", "终端与显示", "Mermaid 图表渲染", "控制 Mermaid 图表在生成过程中何时渲染。", "streaming", piChoice("streaming", "流式渲染", "streaming"), piChoice("final", "完成后渲染", "final"), piChoice("off", "关闭", "off")),
		piBool("images.autoResize", "终端与显示", "自动缩放图片", "发送给模型前将图片限制在 2000×2000 以内。", true),
		piBool("images.blockImages", "终端与显示", "禁止发送图片", "阻止所有图片发送给模型供应商。", false),
	)
	add(
		piText("shellPath", "Shell 与更新", "Shell 程序路径", "pi 执行命令时使用的 Shell；留空使用系统默认。", "系统默认", "", false),
		piText("shellCommandPrefix", "Shell 与更新", "Shell 命令前缀", "加在每条 bash 命令前的前缀，例如用于启用 Shell 别名。", "不添加前缀", "", false),
		piLines("npmCommand", "Shell 与更新", "npm 命令", "用于查询和安装 pi 扩展的命令；每行一个命令参数。", []string{"npm"}, true),
		piLines("selfUpdateCommand", "Shell 与更新", "自更新命令", "pi update 使用的命令；可使用 {packageName}、{version}、{installSpec} 占位符。", []string{}, false),
	)
	add(
		piJSON("packages", "资源与扩展", "扩展包来源", "npm、Git 或本地 pi 扩展包来源；可填写字符串或带资源筛选的对象。", []any{}, true),
		piLines("extensions", "资源与扩展", "扩展路径", "每行一个扩展文件或目录路径。", []string{}, true),
		piJSON("skills", "资源与扩展", "技能路径", "技能文件或目录路径数组；也兼容旧版对象格式。", []any{}, true),
		piLines("prompts", "资源与扩展", "提示词模板路径", "每行一个提示词模板文件或目录路径。", []string{}, true),
		piLines("themes", "资源与扩展", "主题路径", "每行一个主题文件或目录路径。", []string{}, true),
		piBool("enableSkillCommands", "资源与扩展", "注册技能命令", "是否注册 /skill:name 技能命令。", true),
	)
	add(
		piBool("collapseChangelog", "更新与隐私", "折叠更新日志", "更新后将更新说明折叠为简短的一行。", false),
		piBool("enableInstallTelemetry", "更新与隐私", "匿名安装统计", "发送匿名的版本和更新统计；不影响更新检查。", true),
		piBool("enableAnalytics", "更新与隐私", "参与分析统计", "是否同意共享分析数据；默认关闭。", false),
		piBool("warnings.anthropicExtraUsage", "更新与隐私", "Anthropic 额外用量提醒", "Anthropic 订阅认证可能产生付费额外用量时显示提醒。", true),
	)
	add(
		piSelect("queueMode", "兼容字段（旧版）", "旧版消息队列", "旧版设置，pi 会迁移到 steeringMode；通常不要修改。", "one-at-a-time", piChoice("one-at-a-time", "逐条发送", "one-at-a-time"), piChoice("all", "一次发送全部", "all")),
		piBool("websockets", "兼容字段（旧版）", "旧版 WebSocket 开关", "旧版设置，pi 会迁移到 transport；通常不要修改。", false),
		piBool("showCacheMissNotices", "兼容字段（旧版）", "旧版缓存提醒", "旧版设置，pi 会迁移到 notices.cacheMisses；通常不要修改。", false),
	)
	for i := range out {
		switch out[i].Path {
		case "codemode.inlineBudget", "compaction.reserveTokens", "compaction.keepRecentTokens", "retry.maxRetries", "retry.baseDelayMs", "retry.maxAgentDelayMs", "retry.provider.maxRetries", "retry.provider.maxRetryDelayMs":
			out[i].Minimum, out[i].Maximum = 0, 9007199254740991
		case "editorPaddingX":
			out[i].Minimum, out[i].Maximum = 0, 3
		case "autocompleteMaxVisible":
			out[i].Minimum, out[i].Maximum = 3, 20
		case "enabledModels":
			out[i].DefaultText = "全部可用模型"
		case "selfUpdateCommand":
			out[i].DefaultText = "未设置（使用 pi 默认更新方式）"
		case "terminal.hyperlinks", "terminal.trueColor", "terminal.images":
			out[i].Materialize = false
		case "httpIdleTimeoutMs", "websocketConnectTimeoutMs":
			out[i].Minimum, out[i].Maximum = 0, 9007199254740991
		case "queueMode", "websockets", "showCacheMissNotices":
			out[i].Deprecated = true
			out[i].Materialize = false
		}
	}
	return out
}

func piSettingSpecByPath(path string) (piSettingSpec, bool) {
	for _, spec := range piSettingSpecs() {
		if spec.Path == path {
			return spec, true
		}
	}
	return piSettingSpec{}, false
}

func piLookup(root map[string]any, path string) (any, bool) {
	var current any = root
	for _, part := range strings.Split(path, ".") {
		m, ok := current.(map[string]any)
		if !ok {
			return nil, false
		}
		current, ok = m[part]
		if !ok {
			return nil, false
		}
	}
	return current, true
}

func piStore(root map[string]any, path string, value any) {
	parts := strings.Split(path, ".")
	current := root
	for _, part := range parts[:len(parts)-1] {
		next, ok := current[part].(map[string]any)
		if !ok {
			next = map[string]any{}
			current[part] = next
		}
		current = next
	}
	current[parts[len(parts)-1]] = value
}

func piDelete(root map[string]any, path string) {
	parts := strings.Split(path, ".")
	current := root
	for _, part := range parts[:len(parts)-1] {
		next, ok := current[part].(map[string]any)
		if !ok {
			return
		}
		current = next
	}
	delete(current, parts[len(parts)-1])
}

func piClone(value any) any {
	data, err := json.Marshal(value)
	if err != nil {
		return value
	}
	var out any
	if json.Unmarshal(data, &out) != nil {
		return value
	}
	return out
}

func piValueEqual(a, b any) bool {
	if reflect.DeepEqual(a, b) {
		return true
	}
	left, leftErr := json.Marshal(a)
	right, rightErr := json.Marshal(b)
	return leftErr == nil && rightErr == nil && string(left) == string(right)
}

func piDefaultValue(spec piSettingSpec) any {
	return piClone(spec.Default)
}

func piSettingChoiceFor(spec piSettingSpec, value any) (piSettingChoice, bool) {
	for _, choice := range spec.Choices {
		if piValueEqual(choice.Value, value) {
			return choice, true
		}
	}
	return piSettingChoice{}, false
}

func piNumberText(value any) string {
	switch n := value.(type) {
	case int:
		return strconv.Itoa(n)
	case int64:
		return strconv.FormatInt(n, 10)
	case float64:
		if n == float64(int64(n)) {
			return strconv.FormatInt(int64(n), 10)
		}
		return strconv.FormatFloat(n, 'f', -1, 64)
	case json.Number:
		return n.String()
	default:
		return fmt.Sprint(value)
	}
}

func piSettingValueText(spec piSettingSpec, value any) string {
	if value == nil {
		return ""
	}
	switch spec.Kind {
	case piSettingLines:
		if values, ok := value.([]any); ok {
			var lines []string
			for _, item := range values {
				lines = append(lines, fmt.Sprint(item))
			}
			return strings.Join(lines, "\n")
		}
		if values, ok := value.([]string); ok {
			return strings.Join(values, "\n")
		}
	case piSettingJSON:
		data, err := json.MarshalIndent(value, "", "  ")
		if err == nil {
			return string(data)
		}
	case piSettingNumber, piSettingUnion:
		return piNumberText(value)
	case piSettingBool:
		if on, ok := value.(bool); ok {
			if on {
				return "true"
			}
			return "false"
		}
	}
	return fmt.Sprint(value)
}

func piSettingDefaultText(spec piSettingSpec) string {
	if spec.DefaultText != "" {
		return spec.DefaultText
	}
	if spec.Kind == piSettingJSON {
		return "未设置（空对象或数组）"
	}
	if spec.Kind == piSettingLines {
		if values, ok := spec.Default.([]string); ok && len(values) == 0 {
			return "空列表"
		}
		return piSettingValueText(spec, spec.Default)
	}
	if spec.Default == nil || (spec.Kind == piSettingText && fmt.Sprint(spec.Default) == "") {
		return "未设置"
	}
	if choice, ok := piSettingChoiceFor(spec, spec.Default); ok {
		return choice.Label
	}
	return piSettingValueText(spec, spec.Default)
}

func piParseNumber(text string) (any, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, fmt.Errorf("请输入数字")
	}
	if n, err := strconv.ParseInt(text, 10, 64); err == nil {
		return int(n), nil
	}
	n, err := strconv.ParseFloat(text, 64)
	if err != nil {
		return nil, fmt.Errorf("请输入有效数字")
	}
	return n, nil
}

func piParseSetting(spec piSettingSpec, raw string) (any, error) {
	text := strings.TrimSpace(raw)
	switch spec.Kind {
	case piSettingText:
		return strings.TrimRight(raw, "\n"), nil
	case piSettingNumber:
		return piParseNumber(text)
	case piSettingUnion:
		if text == "auto" || text == "disabled" {
			return text, nil
		}
		return piParseNumber(text)
	case piSettingLines:
		if text == "" {
			return []string{}, nil
		}
		var values []string
		for _, line := range strings.Split(text, "\n") {
			line = strings.TrimSpace(line)
			if line != "" {
				values = append(values, line)
			}
		}
		return values, nil
	case piSettingJSON:
		if text == "" {
			return nil, fmt.Errorf("请输入有效的 JSON")
		}
		var value any
		if err := json.Unmarshal([]byte(text), &value); err != nil {
			return nil, fmt.Errorf("JSON 格式错误")
		}
		return value, nil
	default:
		return nil, fmt.Errorf("该设置不支持直接编辑")
	}
}

func piValidateSetting(spec piSettingSpec, value any) error {
	if spec.Kind == piSettingNumber || spec.Kind == piSettingUnion {
		if value == nil {
			return fmt.Errorf("请输入有效数字")
		}
		if n, ok := piFloat64(value); ok {
			if math.IsNaN(n) || math.IsInf(n, 0) || (spec.Kind == piSettingNumber && (n < 0 || math.Trunc(n) != n)) {
				return fmt.Errorf("请输入有效数字")
			}
			if (spec.Maximum > spec.Minimum && (n < spec.Minimum || n > spec.Maximum)) ||
				(spec.Path == "fullscreenWheelScrollLines" && (n < 1 || n > 100)) {
				return fmt.Errorf("数值超出允许范围")
			}
		}
	}
	if spec.Kind == piSettingJSON {
		if value == nil {
			return fmt.Errorf("请输入对象或数组")
		}
		switch spec.Default.(type) {
		case map[string]any:
			if _, ok := value.(map[string]any); !ok {
				return fmt.Errorf("请输入 JSON 对象")
			}
		case []string, []any:
			if _, ok := value.([]any); !ok {
				if spec.Path == "skills" {
					if _, legacy := value.(map[string]any); legacy {
						break
					}
				}
				return fmt.Errorf("请输入 JSON 数组")
			}
		}
	}
	return nil
}

func piFloat64(value any) (float64, bool) {
	switch n := value.(type) {
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case json.Number:
		v, err := n.Float64()
		return v, err == nil
	default:
		return 0, false
	}
}

func piSettingSearchEntries() []settingEntry {
	var entries []settingEntry
	for _, spec := range piSettingSpecs() {
		entries = append(entries, settingEntry{Section: "pi", Label: spec.Label, Keywords: spec.Path + " pi " + spec.Help})
	}
	return entries
}

func piCloneSettingsValues(values map[string]any) map[string]any {
	out := make(map[string]any, len(values))
	for key, value := range values {
		out[key] = piClone(value)
	}
	return out
}
