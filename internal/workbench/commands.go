//go:build !js && !android && !ios

package workbench

// One place for every command. The palette, the menus and the keyboard
// read the same list, so a plugin adds a command without the UI knowing
// where it came from.

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"example.com/pideck/internal/apptext"
	"github.com/nsgo-dev/nsgo/base"
	"github.com/nsgo-dev/nsgo/core"
	"github.com/nsgo-dev/nsgo/icons/lucide"
	"github.com/nsgo-dev/nsgo/ui"
	"github.com/nsgo-dev/nsgo/updater"
)

// appCommand is one thing the app can do, as the palette lists it.
type appCommand struct {
	ID          string
	Label       string
	Description string
	Group       string
	Shortcut    string
	Icon        func() *core.SVG
	// When hides the command when it does not apply; nil always shows.
	When func(*app) bool
	// Hidden keeps a command out of the palette while a key still runs
	// it: closing a tab, cycling tabs, opening the palette itself.
	Hidden bool
	// HookSafe opts a builtin into automatic plugin events. New commands
	// stay unavailable to hooks until their effects have been reviewed.
	HookSafe bool
	Run      func(*app)
}

// builtinCommands is the app's own list. Groups read as the palette's
// sections.
func builtinCommands() []appCommand {
	return []appCommand{
		{ID: "palette", Label: "打开命令面板", Group: "应用", Shortcut: "mod+p", Icon: lucide.Command, Hidden: true, HookSafe: true,
			Run: func(a *app) { a.palette.Set(true) }},
		{ID: "browse-workspace", Label: "浏览文件夹添加工作区…", Group: "工作区", Icon: lucide.FolderOpen,
			Run: func(a *app) { a.openPicker("workspace") }},
		{ID: "batch-remove-projects", Label: "批量移除项目", Group: "工作区", Icon: lucide.Folder,
			When: func(a *app) bool { return len(a.workspaces.Get()) > 0 }, Run: func(a *app) { a.projectRemoveOpen.Set(true) }},
		{ID: "acp-session", Label: "新建 ACP 会话", Group: "会话", Icon: lucide.Bot,
			Run: func(a *app) { a.newACPSessionDefault() }},
		{ID: "acp-session-pick", Label: "新建 ACP 会话（选择预设）…", Group: "会话", Icon: lucide.Bot,
			Run: func(a *app) { a.acpOpenDialog() }},
		{ID: "acp-presets", Label: "管理 ACP 预设…", Group: "会话", Icon: lucide.Settings,
			Run: func(a *app) { a.openACPPresetManager() }},
		{ID: "activity", Label: "活动", Group: "会话", Icon: lucide.Activity,
			Run: func(a *app) { a.openRailTab(railTabActivity) }},
		{ID: "new-session", Label: "新建会话", Group: "会话", Shortcut: "mod+n", Icon: lucide.SquarePen,
			Run: func(a *app) { a.newSession(a.activeWS.Get()) }},
		{ID: "chat-session", Label: "新建对话（不绑定项目）", Group: "会话", Shortcut: "mod+shift+n", Icon: lucide.MessageCircle,
			Run: func(a *app) { a.openChat() }},
		{ID: "agent-session", Label: "用智能体新建会话…", Group: "会话", Icon: lucide.Bot,
			Run: func(a *app) { a.agentApply.Set(false); a.agentOpen.Set(true) }},
		{ID: "agent-bind", Label: "给当前会话选智能体…", Group: "会话", Icon: lucide.Bot,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.agentApply.Set(true); a.agentOpen.Set(true) }},
		{ID: "agent-manage", Label: "管理智能体…", Group: "扩展", Icon: lucide.Settings,
			Run: func(a *app) { a.openAgentManager() }},
		{ID: "tasks", Label: "定时任务…", Group: "自动化", Icon: lucide.CalendarClock,
			Run: func(a *app) { a.openTaskDialog() }},
		{ID: "task-new", Label: "新建定时任务…", Group: "自动化", Icon: lucide.CalendarPlus,
			Run: func(a *app) { a.openTaskForm() }},
		{ID: "workflows", Label: "Agent 编排", Group: "自动化", Icon: lucide.Workflow,
			Run: func(a *app) { a.openWorkflows(nil, false) }},
		{ID: "workflow-new", Label: "新建工作流", Group: "自动化", Icon: lucide.Workflow,
			Run: func(a *app) { a.openWorkflows(nil, true) }},
		{ID: "favorites", Label: "收藏夹…", Group: "会话", Icon: lucide.Star,
			Run: func(a *app) { a.openFavorites() }},
		{ID: "browser", Label: "浏览器", Group: "工具", Icon: lucide.Globe,
			Run: func(a *app) { a.openPane(paneBrowser) }},
		{ID: "notifications", Label: "通知历史", Group: "应用", Icon: lucide.Bell,
			Run: func(a *app) { a.openPane(paneNotifications) }},
		{ID: "review", Label: "评审…", Group: "工作区", Icon: lucide.GitPullRequest,
			Run: func(a *app) { a.openReviewPane() }},
		{ID: "favorite-reply", Label: "收藏最后回复", Group: "会话", Icon: lucide.Star,
			When: func(a *app) bool { s := a.active(); return s != nil && len(s.turns.GetUntracked()) > 0 },
			Run: func(a *app) {
				s := a.active()
				if s == nil {
					return
				}
				ts := s.turns.GetUntracked()
				if len(ts) == 0 {
					a.toast(ui.ToastInfo, "还没有可收藏的回复", "")
					return
				}
				a.favoriteReply(s, ts[len(ts)-1])
			}},
		{ID: "favorite-session", Label: "收藏当前会话", Group: "会话", Icon: lucide.Star,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.favoriteSession(a.active()) }},
		{ID: "copy-session-link", Label: "复制会话链接", Group: "会话", Icon: lucide.Link,
			When: func(a *app) bool { return a.active() != nil }, Run: func(a *app) { a.copySessionLink() }},
		{ID: "image-gen", Label: "生成图片…", Group: "工具", Icon: lucide.Image,
			Run: func(a *app) { a.openImageDialog() }},
		{ID: "video-gen", Label: "生成视频…", Group: "工具", Icon: lucide.Video, Run: func(a *app) { a.openPane(paneVideo) }},
		{ID: "vision-image", Label: "描述图片…", Group: "工具", Icon: lucide.Eye,
			Run: func(a *app) { a.openVisionDialog() }},
		{ID: "translate", Label: "翻译文本…", Group: "工具", Icon: lucide.Languages,
			Run: func(a *app) { a.openTranslation() }},
		{ID: "skill-store", Label: "技能商店…", Group: "工具", Icon: lucide.Sparkles,
			Run: func(a *app) { a.openSkillStore() }},
		{ID: "extension-store", Label: "扩展商店…", Group: "工具", Icon: lucide.Blocks,
			Run: func(a *app) { a.openPiExtensionStore() }},
		{ID: "fork-tree", Label: "查看分叉树…", Group: "会话", Icon: lucide.GitBranch,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.openForkTree() }},
		{ID: "reopen-tab", Label: "恢复关闭的标签", Group: "会话", Shortcut: "mod+alt+t", Icon: lucide.RotateCcw,
			Run: func(a *app) { a.reopenTab() }},
		{ID: "close-tab", Label: "关闭当前标签", Group: "会话", Shortcut: "mod+w", Icon: lucide.X, Hidden: true,
			When: func(a *app) bool {
				return a.editorOpen() || a.activeID.GetUntracked() != "" || a.paneVisible()
			},
			Run: func(a *app) {
				if a.paneVisible() {
					a.closePane(a.activePane.GetUntracked())
					return
				}
				if a.editorOpen() {
					a.closeEditorPane()
					return
				}
				a.closeTab(a.activeID.GetUntracked())
			}},
		{ID: "new-plugin", Label: "新建插件…", Group: "扩展", Icon: lucide.PackagePlus,
			Run: func(a *app) { a.openPluginNew() }},
		{ID: "quick-open", Label: "快速打开文件…", Group: "文件", Shortcut: "mod+k", Icon: lucide.FileSearch,
			When: func(a *app) bool { return a.quickOpenRoot() != "" },
			Run:  func(a *app) { a.openQuickOpen() }},
		{ID: "search-files", Label: "在文件中搜索…", Group: "文件", Shortcut: "mod+alt+f", Icon: lucide.FileSearch,
			When: func(a *app) bool { return a.quickOpenRoot() != "" },
			Run:  func(a *app) { a.openFileSearch() }},
		{ID: "go-to-line", Label: "转到行…", Group: "文件", Shortcut: "mod+g", Icon: lucide.Hash,
			When: func(a *app) bool { return a.editorOpen() && a.editor.activeFile() != nil },
			Run:  func(a *app) { a.openGotoLine() }},
		{ID: "editor-wrap", Label: "自动换行", Group: "文件", Icon: lucide.TextWrap,
			When: func(a *app) bool { return a.editorOpen() },
			Run:  func(a *app) { a.toggleEditorWrap() }},
		{ID: "save-all-files", Label: "保存所有文件", Group: "文件", Shortcut: "mod+alt+s", Icon: lucide.SaveAll,
			When: func(a *app) bool {
				if !a.editorOpen() {
					return false
				}
				for _, f := range a.editor.files.GetUntracked() {
					if f != nil && f.Dirty.GetUntracked() {
						return true
					}
				}
				return false
			},
			Run: func(a *app) { a.saveAllFiles() }},
		{ID: "save-file", Label: "保存文件", Group: "文件", Shortcut: "mod+s", Icon: lucide.Save,
			When: func(a *app) bool {
				return a.editorOpen() && a.editor.activeFile() != nil && a.editor.activeFile().Dirty.GetUntracked()
			},
			Run: func(a *app) { a.saveActiveFile() }},
		{ID: "reload-file", Label: "重新读取文件", Group: "文件", Icon: lucide.RotateCcw, Hidden: true,
			When: func(a *app) bool { return a.editorOpen() && a.editor.activeFile() != nil },
			Run:  func(a *app) { a.reloadActiveFile() }},
		{ID: "close-file", Label: "关闭文件", Group: "文件", Icon: lucide.X, Hidden: true,
			When: func(a *app) bool { return a.editorOpen() && a.editor.activeFile() != nil },
			Run:  func(a *app) { a.closeEditorFile(a.editor.activeFile()) }},
		{ID: "next-tab", Label: "下一个标签", Group: "会话", Shortcut: "ctrl+tab", Icon: lucide.ChevronRight, Hidden: true,
			Run: func(a *app) { a.cycleTab(1) }},
		{ID: "prev-tab", Label: "上一个标签", Group: "会话", Shortcut: "ctrl+shift+tab", Icon: lucide.ChevronLeft, Hidden: true,
			Run: func(a *app) { a.cycleTab(-1) }},
		{ID: "rename", Label: "重命名会话", Group: "会话", Icon: lucide.Pencil,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.askRename(a.active()) }},
		{ID: "export", Label: "导出会话…", Group: "会话", Icon: lucide.FileDown,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.openExport(a.active()) }},
		{ID: "copy-markdown", Label: "复制会话为 Markdown", Group: "会话", Icon: lucide.Copy,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.runSessionExport(a.active(), exportClipboard, false) }},
		{ID: "compact", Label: "压缩上下文", Group: "会话", Icon: lucide.Minimize2,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.compact(a.active()) }},
		{ID: "stop", Label: "停止当前运行", Group: "会话", Icon: lucide.Square,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.stop(a.active()) }},
		{ID: "start-agent", Label: "启动 Agent", Group: "会话", Icon: lucide.Play,
			When: func(a *app) bool { s := a.active(); return s.canControlAgent() && !s.hasAgent() },
			Run:  func(a *app) { a.askRestartAgent(a.active()) }},
		{ID: "restart-agent", Label: "重启 Agent", Group: "会话", Icon: lucide.RefreshCw,
			When: func(a *app) bool { return a.active().canControlAgent() },
			Run:  func(a *app) { a.askRestartAgent(a.active()) }},
		{ID: "close-agent", Label: "关闭 Agent", Group: "会话", Icon: lucide.Power,
			When: func(a *app) bool { s := a.active(); return s.canControlAgent() && s.hasAgent() },
			Run:  func(a *app) { a.askCloseAgent(a.active()) }},
		{ID: "reload-resources", Label: "重载", Group: "会话", Icon: lucide.RotateCw,
			When: func(a *app) bool { return a.active().canReloadResources() },
			Run:  func(a *app) { a.reloadResources(a.active()) }},
		{ID: "reload-session", Label: "重新读取会话", Group: "会话", Icon: lucide.ListRestart,
			When: func(a *app) bool { return a.active().canReloadSession() },
			Run:  func(a *app) { a.reloadSession(a.active()) }},
		{ID: "copy-last", Label: "复制最后回复", Group: "会话", Icon: lucide.Copy,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.copyLastReply() }},
		{ID: "copy-prompt", Label: "复制上一条提问", Group: "会话", Icon: lucide.Quote,
			When: func(a *app) bool { return a.active() != nil },
			Run: func(a *app) {
				if text, ok := a.lastPrompt(); ok {
					a.copyText(text, "提问")
				}
			}},
		{ID: "edit-prompt", Label: "把上一条提问放回输入框", Group: "会话", Icon: lucide.PencilLine,
			When: func(a *app) bool { return a.active() != nil },
			Run: func(a *app) {
				if text, ok := a.lastPrompt(); ok {
					a.active().draft.Set(text)
					a.toast(ui.ToastInfo, "提问已放回输入框", "可以改完再发。")
				}
			}},
		{ID: "copy-id", Label: "复制会话 ID", Group: "会话", Icon: lucide.IdCard,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.copySessionID() }},
		{ID: "reveal-session", Label: "在文件管理器中显示会话", Group: "会话", Icon: lucide.FolderOpen,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.revealSession(a.active()) }},
		{ID: "reconnect-acp", Label: "重新连接 ACP", Group: "会话", Icon: lucide.RefreshCw,
			When: func(a *app) bool { s := a.active(); return s != nil && s.backend == "acp" && s.canControlAgent() },
			Run:  func(a *app) { a.reconnectACP(a.active()) }},
		{ID: "clear-acp-perms", Label: "清除 ACP 权限记忆", Group: "会话", Icon: lucide.ShieldOff,
			When: func(a *app) bool { s := a.active(); return s != nil && s.backend == "acp" },
			Run: func(a *app) {
				if s := a.active(); s != nil {
					s.acpClearPermissions()
					a.saveACPArchive(s)
					a.toast(ui.ToastInfo, "已清除权限记忆", "下次工具调用会重新询问。")
				}
			}},
		{ID: "plan-mode", Label: "计划模式", Group: "会话", Icon: lucide.ClipboardList,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.togglePlanMode(a.active()) }},
		{ID: "goal-mode", Label: "目标模式", Group: "会话", Icon: lucide.Target,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.toggleGoalMode(a.active()) }},
		{ID: "image-mode", Label: "生图模式", Group: "会话", Icon: lucide.Image,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.toggleImageMode(a.active()) }},
		{ID: "cycle-model", Label: "切换到下一个收藏模型", Group: "会话", Shortcut: "ctrl+m", Icon: lucide.Cpu,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.cycleModel(a.active()) }},
		{ID: "cycle-thinking", Label: "切换思考等级", Group: "会话", Shortcut: "ctrl+t", Icon: lucide.Brain,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.cycleThinking(a.active()) }},
		{ID: "chat-outline", Label: "会话大纲…", Group: "会话", Shortcut: "mod+shift+o", Icon: lucide.ListTree, HookSafe: true,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.outlineOpen.Set(true) }},
		{ID: "chat-find", Label: "在会话里查找…", Group: "会话", Shortcut: "mod+shift+f", Icon: lucide.Search,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.openChatFind() }},
		{ID: "search-sessions", Label: "搜索会话内容…", Group: "会话", Shortcut: "mod+f", Icon: lucide.Search,
			Run: func(a *app) { a.openSearch() }},
		{ID: "ask", Label: "并行问询…", Group: "会话", Shortcut: "mod+shift+a", Icon: lucide.MessagesSquare,
			Run: func(a *app) { a.openAsk() }},
		{ID: "fork-last", Label: "分叉上一条提问", Group: "会话", Icon: lucide.GitBranch,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.forkLastTurn() }},
		{ID: "duplicate-session", Label: "复制会话", Group: "会话", Icon: lucide.CopyPlus,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.duplicateSession(a.active()) }},
		{ID: "delete", Label: "删除会话", Group: "会话", Icon: lucide.Trash,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.deleteSession(a.active()) }},

		{ID: "add-workspace", Label: "添加工作区（系统选择器）", Group: "工作区", Icon: lucide.FolderPlus,
			Run: func(a *app) { a.pickNative("workspace") }},
		{ID: "export-projects", Label: "导出项目列表…", Group: "工作区", Icon: lucide.Download,
			Run: func(a *app) { a.exportProjects() }},
		{ID: "import-projects", Label: "导入项目列表…", Group: "工作区", Icon: lucide.Upload,
			Run: func(a *app) { a.pickProjectsFile() }},
		{ID: "add-wsl", Label: "在 WSL 里添加工作区…", Group: "工作区", Icon: lucide.Monitor,
			Run: func(a *app) { a.openTargetDialog(targetWSL) }},
		{ID: "add-ssh", Label: "在 SSH 主机上添加工作区…", Group: "工作区", Icon: lucide.Globe,
			Run: func(a *app) { a.openTargetDialog(targetSSH) }},
		{ID: "import", Label: "导入会话…", Group: "工作区", Icon: lucide.FileInput,
			Run: func(a *app) { a.openImportDialog() }},
		{ID: "import-directory", Label: "从目录导入会话", Group: "工作区", Icon: lucide.FolderInput,
			When: func(a *app) bool { return a.st != nil && !a.transferRunning() },
			Run:  func(a *app) { a.pickSessionDirectory() }},
		{ID: "browse-import", Label: "浏览文件导入会话…", Group: "工作区", Icon: lucide.FolderOpen,
			Run: func(a *app) { a.openPicker("import") }},
		{ID: "open-editor", Label: "在编辑器中打开工作区", Group: "工作区", Icon: lucide.Code,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.openPathInEditor(a.active().WS) }},
		{ID: "open-folder", Label: "在文件管理器中打开工作区", Group: "工作区", Icon: lucide.FolderOpen,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.openWorkspaceFolder(a.active().WS) }},

		{ID: "terminal", Label: "显示 / 隐藏终端", Group: "工具", Shortcut: "ctrl+shift+t", Icon: lucide.SquareTerminal,
			Run: func(a *app) { a.toggleTerminal() }},
		{ID: "terminal-new", Label: "新建终端", Group: "工具", Icon: lucide.Plus,
			Run: func(a *app) { a.newTerminalTab() }},
		{ID: "git", Label: "显示 Git 面板", Group: "工具", Shortcut: "mod+shift+g", Icon: lucide.GitBranch,
			Run: func(a *app) { a.openGit() }},
		{ID: "git-refresh", Label: "刷新 Git 状态", Group: "工具", Icon: lucide.RefreshCw, HookSafe: true,
			Run: func(a *app) { a.git.refreshAll() }},
		{ID: "git-branch", Label: "新建 Git 分支…", Group: "工具", Icon: lucide.GitBranchPlus,
			When: func(a *app) bool { return a.git.state.GetUntracked().IsRepo },
			Run: func(a *app) {
				a.gitNewBranchName.Set("")
				a.gitNewBranchOpen.Set(true)
			}},

		{ID: "prompts", Label: "提示词库", Group: "应用", Shortcut: "mod+shift+p", Icon: lucide.Library,
			Run: func(a *app) { a.openPromptLibrary() }},
		{ID: "quick-messages", Label: "快捷短语", Group: "会话", Shortcut: "mod+shift+m", Icon: lucide.MessageSquareText,
			When: func(a *app) bool { return a.active() != nil }, Run: func(a *app) { a.openQuickMessages(a.active()) }},
		{ID: "reply-shortcuts", Label: "快捷短语与回复规则", Group: "应用", Icon: lucide.MessagesSquare,
			Run: func(a *app) { a.openReplyShortcutSettings() }},
		{ID: "save-prompt", Label: "保存当前草稿为提示词", Group: "会话", Icon: lucide.BookmarkPlus,
			When: func(a *app) bool { return a.active() != nil },
			Run:  func(a *app) { a.saveDraftPrompt() }},
		{ID: "sidebar", Label: "显示 / 隐藏侧栏", Group: "应用", Shortcut: "mod+b", Icon: lucide.PanelLeft, HookSafe: true,
			Run: func(a *app) {
				a.sidebar.Update(func(v bool) bool { return !v })
				a.remember()
			}},
		{ID: "drawer", Label: "显示 / 隐藏会话面板", Group: "应用", Shortcut: "mod+j", Icon: lucide.PanelRight, HookSafe: true,
			Run: func(a *app) {
				a.drawer.Update(func(v bool) bool { return !v })
				a.remember()
			}},
		{ID: "data-dir", Label: "打开数据目录", Group: "应用", Icon: lucide.HardDrive,
			Run: func(a *app) {
				if a.st != nil {
					a.openFolder(localTarget, a.st.dir)
				}
			}},
		{ID: "themes-dir", Label: "打开主题目录", Group: "应用", Icon: lucide.Palette,
			Run: func(a *app) { a.openThemesDir() }},
		{ID: "plugins-dir", Label: "打开插件目录", Group: "应用", Icon: lucide.Puzzle,
			Run: func(a *app) { a.openPluginsDir() }},
		{ID: "reload-addons", Label: "重新加载插件与主题", Group: "应用", Icon: lucide.RefreshCw,
			Run: func(a *app) { a.reloadAddons() }},
		{ID: "shortcuts", Label: "键盘快捷键", Group: "应用", Shortcut: "mod+/", Icon: lucide.Keyboard, HookSafe: true,
			Run: func(a *app) { a.shortcutsQuery.Set(""); a.shortcutsOpen.Set(true) }},
		{ID: "check-updates", Label: "检查更新", Group: "应用", Icon: lucide.CloudDownload,
			Run: func(a *app) { updater.Check(a.cx) }},
		{ID: "appearance", Label: "切换深浅色", Group: "外观", Icon: lucide.SunMoon, Hidden: true,
			Run: func(a *app) { a.cycleTheme() }},
		{ID: "appearance-cycle", Label: "切换深浅色", Group: "外观", Shortcut: "mod+shift+l", Icon: lucide.SunMoon,
			Run: func(a *app) { a.cycleTheme() }},
		{ID: "theme-export", Label: "导出当前主题…", Group: "外观", Icon: lucide.Palette,
			Run: func(a *app) { a.exportTheme() }},
		{ID: "theme-import", Label: "导入主题…", Group: "外观", Icon: lucide.FolderInput,
			Run: func(a *app) { a.importTheme() }},
		{ID: "settings", Label: "设置", Group: "应用", Shortcut: "mod+,", Icon: lucide.Settings, HookSafe: true,
			Run: func(a *app) { a.openSettingsPane() }},
	}
}

// commandList is the app's commands followed by the enabled plugins'.
func (a *app) commandList() []appCommand {
	out := builtinCommands()
	if a.plugins == nil {
		return out
	}
	for _, p := range a.plugins.GetUntracked() {
		if p.Disabled || p.Error != "" {
			continue
		}
		for _, c := range p.Commands {
			cmd := c
			out = append(out, appCommand{
				ID:          pluginCommandID(p.ID, cmd.ID),
				Label:       cmd.Title,
				Description: cmd.Description,
				Group:       firstNonEmpty(cmd.Group, p.Name, "插件"),
				Icon:        pluginIcon(cmd.Icon),
				Run:         func(a *app) { a.runPluginCommand(p.ID, cmd.ID) },
			})
		}
	}
	return out
}

// commandItems turns the commands into the palette's rows.
func (a *app) commandItems() []base.CommandItem {
	var out []base.CommandItem
	all := a.commandList()
	byID := make(map[string]appCommand, len(all))
	for _, c := range all {
		byID[c.ID] = c
	}
	// Commands used last come first, under their own group.
	recent := map[string]bool{}
	for _, id := range a.cfg.RecentCommands {
		c, ok := byID[id]
		if !ok || recent[id] {
			continue
		}
		recent[id] = true
		if c.Hidden || (c.When != nil && !c.When(a)) {
			continue
		}
		icon := c.Icon
		if icon == nil {
			icon = lucide.Command
		}
		out = append(out, base.CommandItem{ID: c.ID, Label: apptext.T(c.Label), Description: apptext.T(c.Description),
			Group: apptext.T("最近"), Shortcut: c.Shortcut, Icon: icon()})
	}
	// The files the editor opened last, so Ctrl+P reaches them too.
	root := a.quickOpenRoot()
	for _, path := range a.cfg.RecentFiles {
		if len(out) >= 200 {
			break
		}
		if _, err := os.Stat(path); err != nil {
			continue
		}
		label := filepath.Base(path)
		if rel, err := filepath.Rel(root, path); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			label = filepath.ToSlash(rel)
		}
		out = append(out, base.CommandItem{ID: "file:" + path, Label: label, Group: apptext.T("最近文件"), Icon: lucide.FileText()})
	}
	for _, c := range all {
		if recent[c.ID] || c.Hidden || (c.When != nil && !c.When(a)) {
			continue
		}
		icon := c.Icon
		if icon == nil {
			icon = lucide.Command
		}
		out = append(out, base.CommandItem{ID: c.ID, Label: apptext.T(c.Label), Description: apptext.T(c.Description),
			Group: apptext.T(c.Group), Shortcut: c.Shortcut, Icon: icon()})
	}
	if a.themes != nil {
		for _, th := range a.themes.GetUntracked() {
			out = append(out, base.CommandItem{ID: "theme:" + th.ID, Label: apptext.T("配色") + " · " + th.Name, Group: apptext.T("外观"),
				Icon: lucide.Palette()})
		}
	}
	// Projects and sessions are palette rows too, as the placeholder says.
	for _, ws := range a.workspaces.GetUntracked() {
		out = append(out, base.CommandItem{ID: "workspace:" + ws.Target.key() + "|" + ws.Path,
			Label: ws.label(), Description: apptext.T("项目"), Group: apptext.T("项目"), Icon: lucide.Folder()})
	}
	sessions := append([]*session(nil), a.all...)
	sort.SliceStable(sessions, func(i, j int) bool {
		return sessions[i].updated.GetUntracked().After(sessions[j].updated.GetUntracked())
	})
	for i, s := range sessions {
		if i >= 60 {
			break
		}
		if a.sessionArchived(s.ID) {
			continue
		}
		out = append(out, base.CommandItem{ID: "session:" + s.ID, Label: s.title.GetUntracked(),
			Description: projectLabel(s.WS), Group: apptext.T("会话"), Icon: lucide.MessageSquare()})
	}
	// Archived sessions stay reachable by name.
	seenArchived := map[string]bool{}
	for _, id := range a.cfg.Archived {
		if id == "" || seenArchived[id] {
			continue
		}
		seenArchived[id] = true
		out = append(out, base.CommandItem{ID: "archived:" + id, Label: a.sessionTitle(id),
			Description: apptext.T("已归档"), Group: apptext.T("已归档"), Icon: lucide.Archive()})
	}
	// Settings are commands too: the palette jumps straight to a section.
	for i, e := range settingsIndex {
		out = append(out, base.CommandItem{ID: "setting:" + strconv.Itoa(i),
			Label: apptext.T("设置") + " · " + apptext.T(e.Label), Description: apptext.T(settingsSectionTitle(e.Section)),
			Group: apptext.T("设置"), Icon: lucide.SlidersHorizontal()})
	}
	return out
}

// runCommand runs a palette item by id.
// openFileFromPalette opens a recent file the palette listed.
func (a *app) openFileFromPalette(path string) {
	root := a.quickOpenRoot()
	if root == "" {
		root = filepath.Dir(path)
	}
	a.openEditorFile(root, path)
}

func (a *app) runCommand(id string) {
	a.palette.Set(false)
	if rest, ok := strings.CutPrefix(id, "theme:"); ok {
		a.setTheme(rest)
		return
	}
	if rest, ok := strings.CutPrefix(id, "workspace:"); ok {
		a.openWorkspaceKey(rest)
		return
	}
	if rest, ok := strings.CutPrefix(id, "file:"); ok {
		a.openFileFromPalette(rest)
		return
	}
	if rest, ok := strings.CutPrefix(id, "archived:"); ok {
		a.openArchived(rest)
		return
	}
	if rest, ok := strings.CutPrefix(id, "session:"); ok {
		if s := a.byID[rest]; s != nil {
			a.selectSession(s)
		}
		return
	}
	if rest, ok := strings.CutPrefix(id, "setting:"); ok {
		if ix, err := strconv.Atoi(rest); err == nil && ix >= 0 && ix < len(settingsIndex) {
			a.openSettingsPane()
			a.openSettingsSection(settingsIndex[ix].Section)
		}
		return
	}
	if rest, ok := strings.CutPrefix(id, "plugin:"); ok {
		name, cmdID, _ := strings.Cut(rest, ":")
		a.runPluginCommand(name, cmdID)
		return
	}
	for _, c := range builtinCommands() {
		if c.ID == id {
			a.rememberCommand(id)
			c.Run(a)
			return
		}
	}
}

// rememberCommand keeps a palette command among the recent ones.
func (a *app) rememberCommand(id string) {
	id = strings.TrimSpace(id)
	if id == "" {
		return
	}
	list := []string{id}
	for _, x := range a.cfg.RecentCommands {
		if x != id {
			list = append(list, x)
		}
	}
	if len(list) > 8 {
		list = list[:8]
	}
	a.cfg.RecentCommands = list
	if a.st != nil {
		a.st.edit(func(c *config) { c.RecentCommands = append([]string(nil), list...) })
	}
}

// runPluginCommand runs one command a plugin contributes.
func (a *app) runPluginCommand(pluginID, commandID string) {
	if a.plugins == nil {
		return
	}
	for _, p := range a.plugins.GetUntracked() {
		if p.ID != pluginID || p.Disabled || p.Error != "" {
			continue
		}
		for _, c := range p.Commands {
			if c.ID != commandID {
				continue
			}
			a.runPluginAction(p, c)
			return
		}
	}
}

// runPluginAction carries out a plugin command's action.
func (a *app) runPluginAction(p plugin, c pluginCommand) {
	a.runPluginActionFor(p, c, a.active(), nil)
}

// runPluginActionFor carries out an action for a command or an event's
// hook, with the event's data available to ${event:key}.
func (a *app) runPluginActionFor(p plugin, c pluginCommand, s *session, data map[string]string) {
	act := c.Action
	act.Prompt = a.expandPluginTextFor(p, act.Prompt, data)
	act.Command = a.expandPluginTextFor(p, act.Command, data)
	act.URL = a.expandPluginTextFor(p, act.URL, data)
	act.Theme = a.expandPluginTextFor(p, act.Theme, data)
	switch act.Type {
	case "prompt", "insert", "":
		if strings.TrimSpace(act.Prompt) == "" {
			a.toast(ui.ToastError, "插件命令没有内容", c.Title)
			return
		}
		if s == nil {
			a.toast(ui.ToastInfo, "先开一个会话", "插件命令会把内容放进输入框。")
			return
		}
		s.draft.Set(act.Prompt)
	case "send":
		if s == nil {
			a.toast(ui.ToastInfo, "先开一个会话", "插件命令要发送到会话。")
			return
		}
		s.draft.Set(act.Prompt)
		a.send()
	case "command":
		// Resolve against the builtin registry, rather than the general
		// palette router. Recheck after interpolation and honor availability.
		for _, builtin := range builtinCommands() {
			if builtin.ID == act.Command {
				if a.inHook && !builtin.HookSafe {
					return
				}
				if builtin.When == nil || builtin.When(a) {
					builtin.Run(a)
				}
				return
			}
		}
		a.toast(ui.ToastError, apptext.T("插件只能执行内置命令：%s", act.Command), c.Title)
	case "url":
		if !strings.HasPrefix(act.URL, "https://") && !strings.HasPrefix(act.URL, "http://") {
			a.toast(ui.ToastError, "插件链接不安全", act.URL)
			return
		}
		a.cx.OpenURL(act.URL, nil)
	case "theme":
		spec := a.themeSpecByName(act.Theme)
		if spec == nil {
			a.toast(ui.ToastError, "找不到主题", act.Theme)
			return
		}
		a.setTheme(spec.ID)
	default:
		a.toast(ui.ToastError, "未知的插件命令", act.Type)
	}
}

// pluginCommandID is a plugin command's palette id.
func pluginCommandID(pluginID, commandID string) string {
	return "plugin:" + pluginID + ":" + commandID
}

// pluginIcon maps a plugin's icon name to one of the app's icons.
func pluginIcon(name string) func() *core.SVG {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "terminal", "shell":
		return lucide.SquareTerminal
	case "git", "branch":
		return lucide.GitBranch
	case "file", "folder":
		return lucide.FolderOpen
	case "search":
		return lucide.Search
	case "play", "run":
		return lucide.Play
	case "check", "done":
		return lucide.Check
	case "list", "todo":
		return lucide.ListTodo
	case "message", "chat":
		return lucide.MessageSquare
	case "bug":
		return lucide.Bug
	case "code":
		return lucide.Code
	case "sparkles", "ai":
		return lucide.Sparkles
	case "palette", "theme":
		return lucide.Palette
	case "globe", "web":
		return lucide.Globe
	case "settings":
		return lucide.Settings
	case "zap":
		return lucide.Zap
	case "star":
		return lucide.Star
	}
	return lucide.Puzzle
}

// copyLastReply copies the newest final answer to the clipboard.
func (a *app) copyLastReply() {
	s := a.active()
	if s == nil {
		return
	}
	ts := s.turns.Get()
	for i := len(ts) - 1; i >= 0; i-- {
		if answer := replyText(ts[i]); answer != "" {
			a.copyText(answer, "回复")
			return
		}
	}
	a.toast(ui.ToastInfo, "没有可复制的回复", "")
}

// lastPrompt is the newest user prompt in the active session.
func (a *app) lastPrompt() (string, bool) {
	s := a.active()
	if s == nil {
		return "", false
	}
	ts := s.turns.Get()
	for i := len(ts) - 1; i >= 0; i-- {
		if ts[i].Prompt != "" {
			return ts[i].Prompt, true
		}
	}
	return "", false
}

// copySessionID copies the active session's id.
func (a *app) copySessionID() {
	s := a.active()
	if s == nil {
		return
	}
	a.copyText(s.ID, "会话 ID")
}

// openThemesDir opens the folder themes are read from.
func (a *app) openThemesDir() {
	a.openAddonDirectory(a.themesDir())
}

// openPluginsDir opens the folder plugins are read from.
func (a *app) openPluginsDir() {
	a.openAddonDirectory(a.pluginsDir())
}

// firstNonEmpty returns the first value that is not blank.
func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// commandShortcut is the key a command shows, for menus.
func (a *app) commandShortcut(id string) string {
	for _, c := range a.commandList() {
		if c.ID == id {
			return c.Shortcut
		}
	}
	return ""
}

// describeCommand is a command's label and group, for error messages.
func describeCommand(id string) string {
	for _, c := range builtinCommands() {
		if c.ID == id {
			return fmt.Sprintf("%s（%s）", c.Label, c.Group)
		}
	}
	return id
}
