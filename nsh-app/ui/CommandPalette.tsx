import { PROFILES } from "./plugins/profiles";
import { pluginActions, runPluginAction } from "./plugins/actions";
import { tr } from './i18n';
import { dialogAnimation } from "./plugins/motion";
import { Text, View } from "nsh";
import { Command, Dialog } from "nsh/base";
import { Icon } from "./icon";
import {
  Activity,
  Archive,
  Check,
  Folder,
  FolderKanban,
  FolderOpen,
  GitBranch,
  House,
  Info,
  Lightbulb,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  PanelRight,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Sun,
  Target,
  Terminal,
  Trash2,
  Wrench,
} from "nsh-icon-lucide";
import { ModelPickerPanel, THINKING_LEVELS, thinkingOptions } from "./ComposerPickers";
import type { Palette } from "./theme";
import { GAP, SPACE, THEME_OPTIONS, type ThemeId } from "./theme";
import type { Workbench } from "./workbench";
import { Kbd } from "./widgets";

function dialogStyle(p: Palette, width: number) {
  return {
    width,
    alignSelf: "center" as const,
    marginHorizontal: "auto" as const,
    marginVertical: "auto" as const,
    backgroundColor: p.paper,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 16,
    borderCurve: "continuous" as const,
    overflow: "hidden" as const,
    boxShadow: p.shadowModal,
  };
}

function cmdFooter(p: Palette, hints: [string, string][]) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.group,
        paddingHorizontal: SPACE.md,
        paddingVertical: SPACE.sm,
        borderTopWidth: 1,
        borderTopColor: p.hairline,
        backgroundColor: p.canvasRaised,
      }}
    >
      <Each of={hints} key={(item) => item[0]}>
        {(item) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
            <Kbd p={p}>{item()[0]}</Kbd>
            <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr(item()[1])}</Text>
          </View>
        )}
      </Each>
      <View style={{ flex: 1 }} />
      <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist }}>Ink Workbench</Text>
    </View>
  );
}

function commandIcon(id: string, dark: boolean): any {
  if (id.startsWith("project:")) return Folder;
  if (id.startsWith("session:")) return MessageSquare;
  if (id === "action:find") return Search;
  if (id === "goal:open") return Target;
  if (id === "goal:pause") return Pause;
  if (id === "goal:resume" || id === "goal:resume5") return Play;
  if (id === "goal:restart") return RotateCcw;
  if (id === "goal:complete") return Check;
  if (id === "goal:clear") return Trash2;
  if (id === "scope:activity") return Activity;
  if (id === "scope:chat") return MessageSquare;
  if (id === "scope:projects") return FolderKanban;
  if (id === "action:new-chat") return MessageSquarePlus;
  if (id === "action:new") return Plus;
  if (id === "action:project") return FolderOpen;
  if (id === "action:home") return House;
  if (id === "action:files") return FolderOpen;
  if (id === "action:git") return GitBranch;
  if (id === "action:terminal") return Terminal;
  if (id === "action:context") return Info;
  if (id === "action:drawer") return PanelRight;
  if (id === "action:model") return Sparkles;
  if (id === "action:thinking") return Lightbulb;
  if (id === "action:theme" || id.startsWith("theme:")) return dark ? Sun : Moon;
  if (id === "action:settings") return Settings;
  if (id === "action:acp-tools") return Wrench;
  if (id === "action:imports") return Archive;
  if (id === "action:refresh") return RefreshCw;
  return Sparkles;
}

export function CommandPalette(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const close = () => wb.paletteOpen.set(false);

  const items = () => {
    const inSession = wb.view() === "session" && !!wb.selectedSessionId();
    const activeTabId = inSession ? wb.selectedSessionId() : null;
    const tabCount = wb.sessionTabIds().length;
    const isPinnedTab = !!activeTabId && wb.pinnedSessionTabIds().includes(activeTabId);
    const goal = wb.currentGoal();
    const canGoal = inSession || !!wb.selectedProjectId();
    const goalItems = canGoal
      ? [
          {
            id: "goal:open",
            label: goal ? "编辑当前目标…" : "开启目标模式…",
            group: "目标",
            keywords: ["goal", "target", "mubiao", "auto", "loop"],
            shortcut: "mod+shift+g",
          },
          ...(goal?.status === "active"
            ? [{ id: "goal:pause", label: "暂停当前目标", group: "目标", keywords: ["goal", "pause", "zanting", "mubiao"] }]
            : []),
          ...(goal && (goal.status === "paused" || goal.status === "blocked")
            ? [{ id: "goal:resume", label: "继续当前目标", group: "目标", keywords: ["goal", "resume", "jixu", "mubiao"] }]
            : []),
          ...(goal?.status === "limit_reached"
            ? [{ id: "goal:resume5", label: "追加 5 轮并继续目标", group: "目标", keywords: ["goal", "resume", "extend", "mubiao"] }]
            : []),
          ...(goal && goal.status !== "active"
            ? [{ id: "goal:restart", label: "重新开始当前目标", group: "目标", keywords: ["goal", "restart", "chongxin", "mubiao"] }]
            : []),
          ...(goal && goal.status !== "completed"
            ? [{ id: "goal:complete", label: "标记当前目标已完成", group: "目标", keywords: ["goal", "complete", "done", "wancheng", "mubiao"] }]
            : []),
          ...(goal
            ? [{ id: "goal:clear", label: "清除当前目标", group: "目标", keywords: ["goal", "clear", "delete", "qingchu", "mubiao"] }]
            : []),
        ]
      : [];
    const commandItems = [
      ...goalItems,
      ...PROFILES.filter(profile => profile.id !== wb.plugins.profiles.current().id).map(profile => ({
        id: `profile:${profile.id}`, label: profile.id === "default" ? "恢复常规工作台" : profile.label,
        group: "工作区", keywords: ["profile", "预设", profile.id],
      })),
      ...pluginActions(wb, "palette").map(c => ({
        id: "plugin:" + c.key, label: c.title, group: c.pluginName, keywords: [c.pluginName, c.key],
      })),
      ...(inSession
        ? [
            { id: "action:find", label: "在当前会话中查找", group: "操作", keywords: ["find", "search", "chazhao", "sousuo"], shortcut: "mod+f" },
            { id: "tab:pin", label: isPinnedTab ? "取消固定当前标签" : "固定当前标签", group: "标签", keywords: ["tab", "pin", "guding", "biaoqian"] },
          ]
        : []),
      ...(inSession || wb.view() === "new"
        ? [{ id: "tab:close", label: "关闭当前标签", group: "标签", keywords: ["tab", "close", "guanbi", "biaoqian"], shortcut: "mod+w" }]
        : []),
      ...(tabCount > 1
        ? [
            { id: "tab:next", label: "切换到下一个标签", group: "标签", keywords: ["tab", "next", "xiayige", "biaoqian"], shortcut: "ctrl+tab" },
            { id: "tab:prev", label: "切换到上一个标签", group: "标签", keywords: ["tab", "prev", "shangyige", "biaoqian"], shortcut: "ctrl+shift+tab" },
            ...(activeTabId
              ? [{ id: "tab:close-others", label: "关闭其他标签", group: "标签", keywords: ["tab", "close", "others", "qita"] }]
              : []),
          ]
        : []),
      ...(tabCount > 0
        ? [{ id: "tab:close-all", label: "关闭全部标签", group: "标签", keywords: ["tab", "close", "all", "quanbu"] }]
        : []),
      { id: "scope:activity", label: "切换到活动", group: "导航", keywords: ["activity", "huodong", "running"], shortcut: "mod+1" },
      { id: "scope:chat", label: "切换到聊天", group: "导航", keywords: ["chat", "liaotian", "pinned"], shortcut: "mod+2" },
      { id: "scope:projects", label: "切换到项目", group: "导航", keywords: ["projects", "xiangmu", "groups"], shortcut: "mod+3" },
      { id: "action:new-chat", label: "新建聊天", group: "操作", keywords: ["new", "chat", "liaotian", "xinjian"] },
      { id: "action:new", label: "新建会话", group: "操作", keywords: ["new", "chat", "pi", "xinjian"], shortcut: "mod+n" },
      { id: "action:project", label: "切换项目…", group: "操作", keywords: ["project", "switch", "qiehuan", "xiangmu"], shortcut: "mod+p" },
      { id: "action:home", label: "回到项目总览", group: "操作", keywords: ["home", "overview", "zonglan"] },
      { id: "action:files", label: "查看项目文件", group: "操作", keywords: ["files", "tree", "wenjian"] },
      { id: "action:git", label: "查看 Git 变更", group: "操作", keywords: ["git", "diff", "status", "biangeng"] },
      { id: "action:terminal", label: "打开内置终端", group: "操作", keywords: ["terminal", "shell", "cmd", "pwsh", "zhongduan"] },
      { id: "action:context", label: "查看运行上下文", group: "操作", keywords: ["context", "info", "pi", "shangxiawen"] },
      { id: "action:drawer", label: wb.drawerOpen() ? "关闭右侧抽屉" : "打开右侧抽屉", group: "操作", keywords: ["drawer", "panel", "chouti"] },
      { id: "action:model", label: "切换模型…", group: "操作", keywords: ["model", "moxing"] },
      { id: "action:thinking", label: "切换思考强度…", group: "操作", keywords: ["thinking", "reasoning", "siskao"] },
      { id: "action:theme", label: wb.scheme() === "dark" ? "切换到浅色主题" : "切换到深色主题", group: "操作", keywords: ["theme", "dark", "light", "zhuti"] },
      ...THEME_OPTIONS.map((opt) => ({
        id: `theme:${opt.id}`,
        label: tr('主题：%{name}', { name: tr(opt.label) }),
        group: "主题",
        keywords: ["theme", "zhuti", opt.id, opt.label, opt.desc],
        checked: wb.theme() === opt.id,
      })),
      { id: "action:settings", label: "打开设置", group: "操作", keywords: ["settings", "preferences", "shezhi", "acp", "import"], shortcut: "mod+," },
      { id: "action:models", label: "管理模型与供应商", group: "操作", keywords: ["models", "provider", "api", "key", "moxing", "gongyingshang"] },
      { id: "action:acp-tools", label: "管理 ACP 工具", group: "操作", keywords: ["acp", "agent", "tool", "gongju"] },
      { id: "action:imports", label: "导入外部会话…", group: "操作", keywords: ["import", "sessions", "daoru"] },
      { id: "action:refresh", label: "刷新项目与会话", group: "操作", keywords: ["refresh", "reload", "shuaxin"] },
    ];
    const projectItems = wb.projects().map((project) => ({
      id: `project:${project.id}`,
      label: tr('项目：%{name}', { name: project.name }),
      group: "项目",
      keywords: [project.path, project.kind, project.id],
      checked: wb.selectedProjectId() === project.id,
    }));
    const sessionItems = wb.sessions().slice(0, 80).map((session) => ({
      id: `session:${session.id}`,
      label: tr('会话：%{title}', { title: session.title }),
      group: "会话",
      keywords: [session.model, session.source, session.provider, session.filePath],
      checked: wb.selectedSessionId() === session.id,
    }));
    return [...commandItems.map((item) => ({ ...item, label: item.id.startsWith('theme:') || item.id.startsWith('plugin:') ? item.label : tr(item.label), group: item.id.startsWith('plugin:') ? item.group : tr(item.group) })), ...projectItems.map((item) => ({ ...item, group: tr(item.group) })), ...sessionItems.map((item) => ({ ...item, group: tr(item.group) }))];
  };

  const run = (id: string) => {
    close();
    if (id.startsWith("profile:")) {
      const profile = PROFILES.find(item => `profile:${item.id}` === id);
      if (profile) wb.plugins.profiles.select(profile.id, wb.drawerOpen);
      return;
    }
    if (id.startsWith("plugin:")) return void runPluginAction(wb, id.slice(7));
    if (id === "action:find") {
      if (wb.view() === "session" && wb.selectedSessionId()) wb.chatSearchOpen.set(true);
    } else if (id === "goal:open") {
      wb.openGoalDialog();
    } else if (id === "goal:pause") {
      void wb.pauseGoal();
    } else if (id === "goal:resume") {
      void wb.resumeGoal();
    } else if (id === "goal:resume5") {
      void wb.resumeGoal(5);
    } else if (id === "goal:restart") {
      void wb.restartGoal();
    } else if (id === "goal:complete") {
      void wb.completeGoal();
    } else if (id === "goal:clear") {
      void wb.clearGoal();
    } else if (id === "tab:pin") {
      const cur = wb.selectedSessionId();
      if (wb.view() === "session" && cur) wb.togglePinSessionTab(cur);
    } else if (id === "tab:close") {
      wb.closeActiveSessionTab();
    } else if (id === "tab:next") {
      wb.cycleSessionTab(1);
    } else if (id === "tab:prev") {
      wb.cycleSessionTab(-1);
    } else if (id === "tab:close-others") {
      const cur = wb.selectedSessionId();
      if (cur) wb.closeOtherSessionTabs(cur);
    } else if (id === "tab:close-all") {
      wb.closeAllSessionTabs();
    } else if (id === "scope:activity") {
      wb.setScope("activity");
    } else if (id === "scope:chat") {
      wb.setScope("chat");
    } else if (id === "scope:projects") {
      wb.setScope("projects");
    } else if (id === "action:new-chat") {
      void wb.startNewChat();
    } else if (id === "action:new") {
      void wb.startNewSession();
    } else if (id === "action:project") {
      wb.picker.set("project");
    } else if (id === "action:home") {
      wb.goHome();
    } else if (id === "action:files") {
      wb.setDrawerTab("files");
      if (!wb.drawerOpen()) wb.toggleDrawer();
    } else if (id === "action:git") {
      wb.setDrawerTab("git");
      if (!wb.drawerOpen()) wb.toggleDrawer();
    } else if (id === "action:terminal") {
      wb.setDrawerTab("terminal");
      if (!wb.drawerOpen()) wb.toggleDrawer();
    } else if (id === "action:context") {
      wb.setDrawerTab("context");
      if (!wb.drawerOpen()) wb.toggleDrawer();
    } else if (id === "action:drawer") {
      wb.toggleDrawer();
    } else if (id === "action:model") {
      if (wb.chat.models().length > 0) wb.picker.set("model");
      else if (wb.usesAcp()) {
        if (wb.chat.status() === "idle" && !wb.chat.preparing()) wb.warmupEngine();
        wb.showToast(tr(wb.chat.preparing() ? "正在加载 ACP 模型列表，请稍候再试" : "当前 ACP 会话暂无可切换模型"), "info");
      } else {
        void wb.syncModelCatalog({ silent: true });
        wb.showToast(tr("正在同步模型列表，请稍候再试"), "info");
      }
    } else if (id === "action:thinking") {
      if (thinkingOptions(wb).length > 0) wb.picker.set("thinking");
      else wb.showToast(tr("当前会话不支持调整思考强度"), "info");
    } else if (id === "action:theme") {
      wb.toggleTheme();
    } else if (id.startsWith("theme:")) {
      wb.setTheme(id.slice("theme:".length) as ThemeId);
    } else if (id === "action:settings" || id === "action:models" || id === "action:acp-tools" || id === "action:imports") {
      wb.openSettings(
        id === "action:models" ? "models" : id === "action:acp-tools" ? "acp" : id === "action:imports" ? "imports" : undefined,
      );
    } else if (id === "action:refresh") {
      wb.refresh();
    } else if (id.startsWith("project:")) {
      wb.selectProject(id.slice("project:".length));
    } else if (id.startsWith("session:")) {
      wb.selectSession(id.slice("session:".length));
    }
  };

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("命令面板")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 640)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View style={{ width: "100%" }}>
        <Command
          items={items()}
          autoFocus
          placeholder={tr("搜索会话、项目或命令…")}
          onSelect={({ id }) => run(id)}
          onCancel={close}
          searchPrefix={<Icon icon={Search} size={14} style={{ color: p.graphite }} />}
          searchBarStyle={{
            borderBottomWidth: 1,
            borderBottomColor: p.hairline,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
            backgroundColor: p.paper,
          }}
          searchStyle={{
            height: 36,
            backgroundColor: "transparent",
            color: p.inkStrong,
            fontSize: 14,
            lineHeight: 20,
            placeholderColor: p.mist,
            caretColor: p.brand,
          }}
          listStyle={{ maxHeight: 400, paddingHorizontal: SPACE.xs, paddingVertical: SPACE.xs }}
          itemClass="rounded-md focus:bg-brand-soft"
          itemStyle={{
            minHeight: 38,
            borderRadius: 7,
            paddingHorizontal: SPACE.sm,
            fontSize: 13,
            color: p.charcoal,
          }}
          renderItem={(value) => (
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flex: 1, minWidth: 0 }}>
              <View
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 6,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: value.id.startsWith("session:") ? p.brandSoft : p.ash,
                  flexShrink: 0,
                }}
              >
                <Icon
                  icon={commandIcon(value.id, wb.scheme() === "dark")}
                  size={12}
                  style={{ color: value.id.startsWith("session:") ? p.brand : p.graphite }}
                />
              </View>
              <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: p.charcoal, numberOfLines: 1 }}>
                {value.label}
              </Text>
              <If when={value.checked}>
                {() => <Icon icon={Check} size={12} style={{ color: p.brand, flexShrink: 0 }} />}
              </If>
              <If when={!!value.shortcutLabel}>
                {() => <Kbd p={p}>{value.shortcutLabel ?? ""}</Kbd>}
              </If>
            </View>
          )}
          groupStyle={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: 0.6,
            color: p.mist,
            paddingHorizontal: SPACE.sm,
            paddingTop: SPACE.xs,
            paddingBottom: SPACE.xs,
          }}
          separatorStyle={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }}
          empty={
            <View style={{ alignItems: "center", paddingVertical: SPACE.xl }}>
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.mist }}>{tr('没有匹配的命令或会话')}</Text>
            </View>
          }
          footer={cmdFooter(p, [
            ["↑↓", "选择"],
            ["↵", "打开"],
            ["Esc", "关闭"],
          ])}
        />
      </View>
    </Dialog>
  );
}

export function ProjectPicker(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const close = () => wb.picker.set(null);
  const projects = () => wb.projects();

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("切换项目")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 560)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View style={{ width: "100%" }}>
        <Command
          items={projects().map((project) => ({
            id: project.id,
            label: tr('项目：%{name}', { name: project.name }),
            group: tr(project.pinned ? "置顶项目" : "项目"),
            keywords: [project.path, project.kind, project.id, project.name],
            checked: wb.selectedProjectId() === project.id,
          }))}
          autoFocus
          placeholder={tr("搜索项目名称或路径…")}
          onSelect={({ id }) => {
            close();
            wb.selectProject(id);
          }}
          onCancel={close}
          searchPrefix={<Icon icon={FolderOpen} size={14} style={{ color: p.graphite }} />}
          searchBarStyle={{
            borderBottomWidth: 1,
            borderBottomColor: p.hairline,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
            backgroundColor: p.paper,
          }}
          searchStyle={{
            height: 36,
            backgroundColor: "transparent",
            color: p.inkStrong,
            fontSize: 14,
            lineHeight: 20,
            placeholderColor: p.mist,
            caretColor: p.brand,
          }}
          listStyle={{ maxHeight: 380, paddingHorizontal: SPACE.xs, paddingVertical: SPACE.xs }}
          itemClass="rounded-md focus:bg-brand-soft"
          itemStyle={{
            minHeight: 46,
            borderRadius: 7,
            paddingHorizontal: SPACE.sm,
            fontSize: 13,
            color: p.charcoal,
          }}
          groupStyle={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: 0.6,
            color: p.mist,
            paddingHorizontal: SPACE.sm,
            paddingTop: SPACE.xs,
            paddingBottom: SPACE.xs,
          }}
          separatorStyle={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }}
          renderItem={(entry) => {
            const project = projects().find((item) => item.id === entry.id);
            return (
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingVertical: SPACE.xs }}>
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <Text
                    style={{
                      fontSize: 13,
                      lineHeight: 18,
                      fontWeight: entry.checked ? 600 : 500,
                      color: entry.checked ? p.inkStrong : p.charcoal,
                      numberOfLines: 1,
                    }}
                  >
                    {project?.name ?? entry.label}
                  </Text>
                  <Text style={{ fontSize: 11, lineHeight: 15, color: p.mist, numberOfLines: 1 }}>
                    {project ? tr('%{path} · %{count} 个会话', { path: project.path, count: project.sessionCount }) : ""}
                  </Text>
                </View>
                <If when={entry.checked}>
                  <Icon icon={Check} size={14} style={{ color: p.brand }} />
                </If>
              </View>
            );
          }}
          empty={
            <View style={{ alignItems: "center", paddingVertical: SPACE.xl }}>
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.mist }}>{tr('没有匹配的项目')}</Text>
            </View>
          }
          footer={cmdFooter(p, [
            ["↑↓", "选择"],
            ["↵", "切换项目"],
            ["Esc", "取消"],
          ])}
        />
      </View>
    </Dialog>
  );
}

export function ModelPicker(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const close = () => wb.picker.set(null);

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("选择模型")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 480)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View style={{ width: "100%" }}>
        <ModelPickerPanel wb={wb} p={p} onClose={close} maxListHeight={360} autoFocus />
        {cmdFooter(p, [
          ["↑↓", "选择"],
          ["↵", "切换模型"],
          ["Esc", "取消"],
        ])}
      </View>
    </Dialog>
  );
}

export function ThinkingPicker(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const close = () => wb.picker.set(null);
  const current = wb.chat.thinkingLevel;

  const list = thinkingOptions(wb);

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("选择思考强度")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 460)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View style={{ width: "100%" }}>
        <Command
          items={list.map((item) => ({
            id: item.level,
            label: `${item.label} · ${item.level}`,
            keywords: [item.hint, item.level],
            checked: current() === item.level,
          }))}
          autoFocus
          placeholder={tr("选择思考强度…")}
          onSelect={({ id }) => {
            close();
            void wb.setThinking(id);
          }}
          onCancel={close}
          searchPrefix={<Icon icon={Lightbulb} size={14} style={{ color: p.thinking }} />}
          searchBarStyle={{
            borderBottomWidth: 1,
            borderBottomColor: p.hairline,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
            backgroundColor: p.paper,
          }}
          searchStyle={{
            height: 36,
            backgroundColor: "transparent",
            color: p.inkStrong,
            fontSize: 14,
            lineHeight: 20,
            placeholderColor: p.mist,
            caretColor: p.brand,
          }}
          listStyle={{ paddingHorizontal: SPACE.xs, paddingVertical: SPACE.xs }}
          itemClass="rounded-md focus:bg-brand-soft"
          itemStyle={{
            minHeight: 42,
            borderRadius: 7,
            paddingHorizontal: SPACE.sm,
            fontSize: 13,
            color: p.charcoal,
          }}
          separatorStyle={{ height: 1, backgroundColor: p.hairline, marginVertical: SPACE.xs }}
          renderItem={(entry) => {
            const level = THINKING_LEVELS.find((item) => item.level === entry.id);
            return (
              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingVertical: SPACE.xs }}>
                <View style={{ flex: 1, gap: GAP.tight }}>
                  <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: entry.checked ? 600 : 500, color: entry.checked ? p.inkStrong : p.charcoal }}>
                    {level ? `${level.label}（${level.level}）` : entry.label}
                  </Text>
                  <Text style={{ fontSize: 11, lineHeight: 14, color: p.mist }}>{level?.hint ?? ""}</Text>
                </View>
                <If when={entry.checked}>
                  <Icon icon={Check} size={14} style={{ color: p.brand }} />
                </If>
              </View>
            );
          }}
          footer={cmdFooter(p, [
            ["↑↓", "选择"],
            ["↵", "应用"],
            ["Esc", "取消"],
          ])}
        />
      </View>
    </Dialog>
  );
}

