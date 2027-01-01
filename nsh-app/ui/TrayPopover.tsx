import { tr } from "./i18n";
import { Image, signal, Text, View } from "nsh";
import {
  Activity,
  ChevronRight,
  CircleStop,
  Folder,
  FolderOpen,
  MessageSquarePlus,
  Moon,
  PackageCheck,
  Power,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Terminal,
} from "nsh-icon-lucide";
import markDark from "../assets/pideck-mark-dark.svg";
import markLight from "../assets/pideck-mark-light.svg";
import type { AppDirectoryKind, Project, Session } from "./api";
import { Icon } from "./icon";
import {
  CONTROL,
  EASE_OUT,
  FONT_SANS,
  GAP,
  RADIUS,
  relTime,
  SPACE,
  TABULAR_NUMS,
  themeOption,
  TYPE,
  type Palette,
} from "./theme";
import type { Workbench } from "./workbench";

export const TRAY_POPOVER_WIDTH = 336;
export const TRAY_MAX_SESSIONS = 4;
export const TRAY_MAX_PROJECTS = 4;

/** 托盘面板格式塔间距契约（全部源自 4pt SPACE/GAP 体系，严格满足组内 < 组间）。 */
export const TRAY_SPACING = {
  /** L0 原子单元内：图标与标签、标题与副标题、状态点与文字 */
  atom: GAP.tight,
  /** L1 同组兄弟项 / 标题与内容：快捷按钮网格、项目胶囊、底部工具项 */
  cluster: GAP.related,
  /** L2 列表项行内紧凑间距与卡片内边距 */
  cardPadding: SPACE.md,
  rowPadX: SPACE.md,
  rowPadY: SPACE.sm,
  /** L3 独立功能区块之间 & 面板外围呼吸感 */
  section: GAP.block,
  shellPadX: SPACE.lg,
  shellPadY: SPACE.lg,
  barPadY: SPACE.md,
} as const;

export interface TraySessionSummary {
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  updatedAt: number;
  running: boolean;
  completed: boolean;
  failed: boolean;
  session: Session;
}

export function hasTrayUpdate(wb: Workbench): boolean {
  const phase = wb.updater.status()?.release?.phase;
  return phase === "available" || phase === "downloading" || phase === "ready";
}

export interface TrayActions {
  /** 主窗口当前是否可见（用于切换「打开主窗口」/「隐藏窗口」文案与视觉权重）。 */
  isWindowVisible: () => boolean;
  /** 显示并聚焦主窗口。 */
  showMainWindow: () => void;
  /** 隐藏主窗口到托盘。 */
  hideMainWindow: () => void;
  /** 切换主窗口显隐。 */
  toggleMainWindow: () => void;
  /** 关闭托盘浮窗（不退出应用）。 */
  closePopover: () => void;
  /** 退出整个应用。 */
  quitApp: () => void;
}

function projectNameMap(projects: readonly Project[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const project of projects) {
    map.set(project.id, project.name || project.path);
  }
  return map;
}

/** 汇总托盘展示用的优先会话列表：运行中会话置顶，其次按最近更新时间排序。 */
export function selectTraySessions(wb: Workbench, limit = TRAY_MAX_SESSIONS): TraySessionSummary[] {
  const names = projectNameMap(wb.projects());
  const byId = new Map<string, Session>();
  const add = (list: Iterable<Session>) => {
    for (const item of list) {
      if (!item?.id || item.isSubagent || item.status === "archived") continue;
      const existing = byId.get(item.id);
      if (!existing || (item.updatedAt || 0) > (existing.updatedAt || 0)) {
        byId.set(item.id, item);
      }
    }
  };
  add(wb.globalSessions());
  add(wb.sessions());
  add(Object.values(wb.knownSessions()));

  const runtimes = wb.runtimes();
  const runningIds = new Set<string>();
  for (const rt of runtimes) {
    if (rt.streaming && rt.sessionId) runningIds.add(rt.sessionId);
  }

  const summaries: TraySessionSummary[] = [];
  for (const session of byId.values()) {
    const indicator = wb.sessionIndicator(session.id);
    const running = runningIds.has(session.id) || indicator === "running";
    summaries.push({
      id: session.id,
      projectId: session.projectId,
      projectName: names.get(session.projectId) || tr("默认工作区"),
      title: (session.title || tr("新对话")).trim() || tr("新对话"),
      updatedAt: session.updatedAt || 0,
      running,
      completed: !running && indicator === "completed",
      failed: !running && indicator === "failed",
      session,
    });
  }

  summaries.sort((a, b) => {
    if (a.running !== b.running) return a.running ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });

  return summaries.slice(0, limit);
}

/** 选择托盘快捷项目：置顶优先，其次当前选中项目，再按顺序取前 N 个（过滤全局聊天占位）。 */
export function selectTrayProjects(wb: Workbench, limit = TRAY_MAX_PROJECTS): Project[] {
  const chatId = wb.chatProjectId();
  const selectedId = wb.selectedProjectId();
  const visible = wb.projects().filter((project) => project.id !== chatId);
  const sorted = [...visible].sort((a, b) => {
    if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    if (a.id === selectedId) return -1;
    if (b.id === selectedId) return 1;
    return (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0);
  });
  return sorted.slice(0, limit);
}

/** 根据当前内容估算托盘浮窗高度（严格 4pt 对齐），用于打开无边框浮窗时的初始定位。 */
export function estimateTrayPopoverHeight(sessionCount: number, projectCount: number): number {
  const header = 56;
  const quickActions = 148;
  const sessionsHeader = 20;
  const sessionsBody = sessionCount > 0 ? sessionCount * 56 + (sessionCount - 1) * TRAY_SPACING.atom : 48;
  const sessionsSection = sessionsHeader + TRAY_SPACING.cluster + sessionsBody;
  const projectsSection = projectCount > 0 ? 20 + TRAY_SPACING.cluster + (projectCount > 2 ? 64 : 28) : 0;
  const dirsSection = 20 + TRAY_SPACING.cluster + CONTROL.sm;
  const bodySectionsGap = projectsSection > 0 ? TRAY_SPACING.section * 3 : TRAY_SPACING.section * 2;
  const body =
    TRAY_SPACING.shellPadY * 2 + quickActions + sessionsSection + projectsSection + dirsSection + bodySectionsGap;
  const footer = 48;
  return Math.ceil((header + body + footer) / 4) * 4;
}

function QuickActionTile(props: {
  p: Palette;
  testID: string;
  icon: typeof Search;
  title: string;
  subtitle: string;
  primary?: boolean;
  disabled?: boolean;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      focusable={!props.disabled}
      accessible
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.disabled ? undefined : props.onPress}
      style={{
        flex: 1,
        minWidth: 0,
        padding: TRAY_SPACING.cardPadding,
        borderRadius: RADIUS.panel,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: props.primary ? props.p.brandBorder : props.p.hairlineStrong,
        backgroundColor: props.primary ? props.p.brandSoft : props.p.canvas,
        gap: TRAY_SPACING.atom,
        opacity: props.disabled ? 0.52 : 1,
        cursor: props.disabled ? "default" : "pointer",
        ...EASE_OUT,
      }}
      hoverStyle={
        props.disabled
          ? undefined
          : {
              backgroundColor: props.primary ? props.p.brandSoft : props.p.ash,
              borderColor: props.primary ? props.p.brand : props.p.hairlineBold,
            }
      }
      focusVisibleStyle={
        props.disabled
          ? undefined
          : {
              borderColor: props.primary ? props.p.brand : props.p.accentBorder,
              backgroundColor: props.primary ? props.p.brandSoft : props.p.ashHover,
            }
      }
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: TRAY_SPACING.atom }}>
        <Icon
          icon={props.icon}
          size={14}
          style={{ color: props.primary ? props.p.brand : props.p.ink }}
        />
        <Text
          style={{
            flex: 1,
            fontFamily: FONT_SANS,
            fontSize: TYPE.caption,
            lineHeight: 16,
            fontWeight: 600,
            color: props.p.inkStrong,
            numberOfLines: 1,
          }}
        >
          {props.title}
        </Text>
      </View>
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: TYPE.micro,
          lineHeight: 16,
          color: props.primary ? props.p.charcoal : props.p.graphite,
          fontVariant: TABULAR_NUMS,
          numberOfLines: 1,
        }}
      >
        {props.subtitle}
      </Text>
    </View>
  );
}

function DirectoryChip(props: {
  p: Palette;
  testID: string;
  icon: typeof FolderOpen;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      focusable
      accessible
      accessibilityLabel={props.accessibilityLabel}
      onPress={props.onPress}
      style={{
        flex: 1,
        minWidth: 0,
        height: CONTROL.sm,
        paddingHorizontal: SPACE.sm,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: props.p.hairlineStrong,
        backgroundColor: props.p.canvas,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: TRAY_SPACING.atom,
        cursor: "pointer",
        ...EASE_OUT,
      }}
      hoverStyle={{
        backgroundColor: props.p.ash,
        borderColor: props.p.hairlineBold,
      }}
      focusVisibleStyle={{
        borderColor: props.p.brand,
        backgroundColor: props.p.ashHover,
      }}
    >
      <Icon icon={props.icon} size={12} style={{ color: props.p.graphite }} />
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: TYPE.caption,
          lineHeight: 16,
          fontWeight: 500,
          color: props.p.charcoal,
          numberOfLines: 1,
        }}
      >
        {props.label}
      </Text>
    </View>
  );
}

function FooterAction(props: {
  p: Palette;
  testID: string;
  icon: typeof Settings;
  label: string;
  badgeDot?: boolean;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      role="button"
      focusable
      accessible
      accessibilityLabel={props.label}
      onPress={props.onPress}
      style={{
        height: CONTROL.sm,
        paddingHorizontal: SPACE.sm,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        gap: TRAY_SPACING.atom,
        cursor: "pointer",
        ...EASE_OUT,
      }}
      hoverStyle={{
        backgroundColor: props.danger ? props.p.dangerBg : props.p.ash,
      }}
      focusVisibleStyle={{
        backgroundColor: props.danger ? props.p.dangerBg : props.p.ashHover,
      }}
    >
      <Icon
        icon={props.icon}
        size={13}
        style={{ color: props.danger ? props.p.danger : props.p.graphite }}
      />
      <Text
        style={{
          fontFamily: FONT_SANS,
          fontSize: TYPE.caption,
          lineHeight: 16,
          fontWeight: 500,
          color: props.danger ? props.p.danger : props.p.charcoal,
        }}
      >
        {props.label}
      </Text>
      <If when={!!props.badgeDot}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: RADIUS.pill,
            backgroundColor: props.p.brand,
          }}
        />
      </If>
    </View>
  );
}

/**
 * 系统托盘速控浮窗：遵循 PiDeck Ink Workbench 视觉语言与 4pt 格式塔间距层级
 * （原子配对 4pt < 同组间距 8pt < 区块间距 16pt）。
 */
export function TrayPopover(props: {
  wb: Workbench;
  actions: TrayActions;
  desktop?: boolean;
}) {
  const { wb, actions } = props;
  const releasing = signal(false);

  const p = () => wb.plugins.active().palette;
  const scheme = () => wb.scheme();
  const runtimes = () => wb.runtimes();
  const runningCount = () => wb.runningSessionCount();
  const idleCount = () => runtimes().filter((rt) => !rt.streaming).length;
  const sessions = () => selectTraySessions(wb);
  const projects = () => selectTrayProjects(wb);
  const windowVisible = () => actions.isWindowVisible();
  const currentProjectName = () => {
    const selected = wb.selectedProject();
    if (selected && selected.id !== wb.chatProjectId()) return selected.name;
    return tr("快速对话");
  };
  const updateAvailable = () => hasTrayUpdate(wb);
  const statusSummary = () => {
    const running = runningCount();
    const total = runtimes().length;
    if (running > 0) return tr("%{running} 个会话运行中 · %{total} 常驻", { running, total });
    if (total > 0) return tr("%{total} 个后台常驻进程", { total });
    return tr("工作台就绪");
  };

  function runAndDismiss(fn: () => void) {
    actions.closePopover();
    fn();
  }

  function handleNewChat() {
    runAndDismiss(() => {
      actions.showMainWindow();
      const selected = wb.selectedProject();
      if (selected && selected.id !== wb.chatProjectId()) {
        wb.startNewSessionFor(selected.id);
      } else {
        wb.startNewChat();
      }
    });
  }

  function handleOpenPalette() {
    runAndDismiss(() => {
      actions.showMainWindow();
      wb.paletteOpen.set(true);
    });
  }

  function handleReleaseIdle() {
    if (releasing() || idleCount() === 0) return;
    releasing.set(true);
    void wb.releaseIdleAgents(false).finally(() => releasing.set(false));
  }

  function handleToggleTheme() {
    wb.toggleTheme();
  }

  function handleOpenSession(item: TraySessionSummary) {
    runAndDismiss(() => {
      actions.showMainWindow();
      wb.openSession(item.session);
    });
  }

  function handleStopSession(item: TraySessionSummary) {
    void wb.stopSession(item.session);
  }

  function handleNewProjectChat(project: Project) {
    runAndDismiss(() => {
      actions.showMainWindow();
      wb.startNewSessionFor(project.id);
    });
  }

  function handleOpenAppDir(kind: AppDirectoryKind) {
    runAndDismiss(() => {
      void wb.openAppDir(kind);
    });
  }

  function handleOpenSettings(category?: "update" | "about") {
    runAndDismiss(() => {
      actions.showMainWindow();
      wb.openSettings(category);
      if (category === "update" && !updateAvailable()) void wb.checkUpdate();
    });
  }

  return (
    <View
      testID="tray-popover"
      style={{
        width: TRAY_POPOVER_WIDTH,
        backgroundColor: p().paper,
        borderRadius: RADIUS.card,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: p().hairlineStrong,
        overflow: "hidden",
        boxShadow: props.desktop ? undefined : p().shadowPopover,
      }}
    >
      {/* Zone 1: 状态与主窗切换顶栏 */}
      <View
        testID="tray-header"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: TRAY_SPACING.cluster,
          paddingHorizontal: TRAY_SPACING.shellPadX,
          paddingVertical: TRAY_SPACING.barPadY,
          backgroundColor: p().canvasRaised,
          borderBottomWidth: 1,
          borderColor: p().hairline,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: TRAY_SPACING.cluster }}>
          <View
            style={{
              width: CONTROL.sm,
              height: CONTROL.sm,
              borderRadius: RADIUS.control,
              borderCurve: "continuous",
              backgroundColor: p().paper,
              borderWidth: 1,
              borderColor: p().hairlineStrong,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Image
              src={scheme() === "dark" ? markDark : markLight}
              style={{ width: 16, height: 16, objectFit: "contain" }}
            />
          </View>
          <View testID="tray-header-meta" style={{ flex: 1, minWidth: 0, gap: TRAY_SPACING.atom }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: TRAY_SPACING.atom }}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: TYPE.body,
                  lineHeight: 16,
                  fontWeight: 600,
                  color: p().inkStrong,
                }}
              >
                PiDeck
              </Text>
              <If when={runningCount() > 0}>
                <View
                  testID="tray-running-badge"
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: TRAY_SPACING.atom,
                    paddingHorizontal: SPACE.xs,
                    borderRadius: RADIUS.pill,
                    backgroundColor: p().warningBg,
                    borderWidth: 1,
                    borderColor: p().warningBorder,
                  }}
                >
                  <View style={{ width: 6, height: 6, borderRadius: RADIUS.pill, backgroundColor: p().statusRunning }} />
                  <Text
                    style={{
                      fontFamily: FONT_SANS,
                      fontSize: TYPE.micro,
                      lineHeight: 16,
                      fontWeight: 600,
                      color: p().warning,
                      fontVariant: TABULAR_NUMS,
                    }}
                  >
                    {runningCount()}
                  </Text>
                </View>
              </If>
            </View>
            <Text
              testID="tray-status-text"
              style={{
                fontFamily: FONT_SANS,
                fontSize: TYPE.micro,
                lineHeight: 16,
                color: p().graphite,
                fontVariant: TABULAR_NUMS,
                numberOfLines: 1,
              }}
            >
              {statusSummary()}
            </Text>
          </View>
        </View>

        <View
          testID="tray-toggle-window"
          role="button"
          focusable
          accessible
          accessibilityLabel={windowVisible() ? tr("隐藏主窗口") : tr("打开主窗口")}
          onPress={() => {
            if (windowVisible()) {
              actions.closePopover();
              actions.hideMainWindow();
            } else {
              actions.closePopover();
              actions.showMainWindow();
            }
          }}
          style={{
            height: CONTROL.sm,
            paddingHorizontal: SPACE.md,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            borderWidth: 1,
            borderColor: windowVisible() ? p().hairlineStrong : p().ink,
            backgroundColor: windowVisible() ? p().paper : p().ink,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            ...EASE_OUT,
          }}
          hoverStyle={{
            backgroundColor: windowVisible() ? p().ash : p().charcoal,
            borderColor: windowVisible() ? p().hairlineBold : p().charcoal,
          }}
          focusVisibleStyle={{
            borderColor: p().brand,
          }}
        >
          <Text
            style={{
              fontFamily: FONT_SANS,
              fontSize: TYPE.caption,
              lineHeight: 16,
              fontWeight: 600,
              color: windowVisible() ? p().charcoal : p().paper,
            }}
          >
            {windowVisible() ? tr("隐藏窗口") : tr("打开主窗口")}
          </Text>
        </View>
      </View>

      {/* Zone 2: 主内容区（区块间 GAP.block=16 > 组内 GAP.related=8 > 原子内 GAP.tight=4） */}
      <View
        testID="tray-body"
        style={{
          paddingHorizontal: TRAY_SPACING.shellPadX,
          paddingVertical: TRAY_SPACING.shellPadY,
          gap: TRAY_SPACING.section,
        }}
      >
        {/* Section A: 常用快捷操作 2x2 网格 */}
        <View testID="tray-quick-actions" style={{ gap: TRAY_SPACING.cluster }}>
          <View testID="tray-quick-row-1" style={{ flexDirection: "row", gap: TRAY_SPACING.cluster }}>
            <QuickActionTile
              p={p()}
              testID="tray-action-new-chat"
              icon={MessageSquarePlus}
              title={tr("新建对话")}
              subtitle={currentProjectName()}
              primary
              accessibilityLabel={tr("在当前项目新建对话")}
              onPress={handleNewChat}
            />
            <QuickActionTile
              p={p()}
              testID="tray-action-palette"
              icon={Search}
              title={tr("命令面板")}
              subtitle={tr("速搜会话与项目")}
              accessibilityLabel={tr("打开命令面板")}
              onPress={handleOpenPalette}
            />
          </View>
          <View testID="tray-quick-row-2" style={{ flexDirection: "row", gap: TRAY_SPACING.cluster }}>
            <QuickActionTile
              p={p()}
              testID="tray-action-release-idle"
              icon={Activity}
              title={releasing() ? tr("释放中…") : tr("释放空闲")}
              subtitle={idleCount() > 0 ? tr("%{count} 个空闲进程", { count: idleCount() }) : tr("无空闲进程")}
              disabled={idleCount() === 0 || releasing()}
              accessibilityLabel={tr("释放空闲后台进程")}
              onPress={handleReleaseIdle}
            />
            <QuickActionTile
              p={p()}
              testID="tray-action-theme"
              icon={scheme() === "dark" ? Moon : Sun}
              title={tr("切换主题")}
              subtitle={tr(themeOption(wb.theme()).label)}
              accessibilityLabel={tr("切换界面主题")}
              onPress={handleToggleTheme}
            />
          </View>
        </View>

        {/* Section B: 活跃与最近会话 */}
        <View testID="tray-sessions-section" style={{ gap: TRAY_SPACING.cluster }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: TRAY_SPACING.cluster }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: TRAY_SPACING.atom }}>
              <Text
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: TYPE.micro,
                  lineHeight: 16,
                  fontWeight: 600,
                  color: p().graphite,
                }}
              >
                {tr("活跃与最近会话")}
              </Text>
              <If when={runningCount() > 0}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: TYPE.micro,
                    lineHeight: 16,
                    fontWeight: 500,
                    color: p().warning,
                    fontVariant: TABULAR_NUMS,
                  }}
                >
                  {tr("· %{count} 运行中", { count: runningCount() })}
                </Text>
              </If>
            </View>
            <If when={sessions().length > 0}>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={tr("在主窗口查看全部会话")}
                onPress={() =>
                  runAndDismiss(() => {
                    actions.showMainWindow();
                    wb.goHome();
                  })
                }
                style={{
                  paddingHorizontal: SPACE.xs,
                  borderRadius: RADIUS.xs,
                  cursor: "pointer",
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: p().ash }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.micro, lineHeight: 16, color: p().slate }}>
                  {tr("全部")}
                </Text>
              </View>
            </If>
          </View>

          <If
            when={sessions().length > 0}
            else={
              <View
                testID="tray-sessions-empty"
                style={{
                  padding: TRAY_SPACING.cardPadding,
                  borderRadius: RADIUS.control,
                  borderCurve: "continuous",
                  backgroundColor: p().canvas,
                  borderWidth: 1,
                  borderColor: p().hairline,
                  alignItems: "center",
                }}
              >
                <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 16, color: p().graphite }}>
                  {tr("暂无最近会话，点击上方新建对话开始")}
                </Text>
              </View>
            }
          >
            {() => (
              <View testID="tray-sessions-list" style={{ gap: TRAY_SPACING.atom }}>
                <Each of={sessions()} key={(item) => item.id}>
                  {(getItem) => {
                    const item = getItem;
                    const dotColor = () =>
                      item().running
                        ? p().statusRunning
                        : item().failed
                          ? p().danger
                          : item().completed
                            ? p().info
                            : p().mist;
                    return (
                      <View
                        testID={`tray-session-${item().id}`}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: TRAY_SPACING.cluster,
                          paddingHorizontal: TRAY_SPACING.rowPadX,
                          paddingVertical: TRAY_SPACING.rowPadY,
                          borderRadius: RADIUS.control,
                          borderCurve: "continuous",
                          backgroundColor: item().running ? p().warningBg : p().canvas,
                          borderWidth: 1,
                          borderColor: item().running ? p().warningBorder : p().hairline,
                          ...EASE_OUT,
                        }}
                        hoverStyle={{
                          backgroundColor: item().running ? p().warningBg : p().ash,
                          borderColor: item().running ? p().warning : p().hairlineStrong,
                        }}
                      >
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={tr("打开会话 %{title}", { title: item().title })}
                          onPress={() => handleOpenSession(item())}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: TRAY_SPACING.cluster,
                            cursor: "pointer",
                          }}
                        >
                          <View
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: RADIUS.pill,
                              backgroundColor: dotColor(),
                            }}
                          />
                          <View style={{ flex: 1, minWidth: 0, gap: TRAY_SPACING.atom }}>
                            <Text
                              style={{
                                fontFamily: FONT_SANS,
                                fontSize: TYPE.caption,
                                lineHeight: 16,
                                fontWeight: 500,
                                color: p().ink,
                                numberOfLines: 1,
                              }}
                            >
                              {item().title}
                            </Text>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: TRAY_SPACING.atom }}>
                              <Text
                                style={{
                                  flexShrink: 1,
                                  fontFamily: FONT_SANS,
                                  fontSize: TYPE.micro,
                                  lineHeight: 16,
                                  color: p().graphite,
                                  numberOfLines: 1,
                                }}
                              >
                                {item().projectName}
                              </Text>
                              <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.micro, lineHeight: 16, color: p().mist }}>
                                ·
                              </Text>
                              <Text
                                style={{
                                  fontFamily: FONT_SANS,
                                  fontSize: TYPE.micro,
                                  lineHeight: 16,
                                  color: item().running ? p().warning : p().graphite,
                                  fontVariant: TABULAR_NUMS,
                                }}
                              >
                                {item().running ? tr("运行中") : relTime(item().updatedAt)}
                              </Text>
                            </View>
                          </View>
                        </View>

                        <If
                          when={item().running}
                          else={<Icon icon={ChevronRight} size={13} style={{ color: p().mist }} />}
                        >
                          <View
                            testID={`tray-stop-${item().id}`}
                            role="button"
                            focusable
                            accessible
                            accessibilityLabel={tr("停止会话 %{title}", { title: item().title })}
                            onPress={() => handleStopSession(item())}
                            style={{
                              width: CONTROL.sm,
                              height: CONTROL.sm,
                              borderRadius: RADIUS.control,
                              borderCurve: "continuous",
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                              ...EASE_OUT,
                            }}
                            hoverStyle={{ backgroundColor: p().dangerBg }}
                            focusVisibleStyle={{ backgroundColor: p().dangerBg }}
                          >
                            <Icon icon={CircleStop} size={14} style={{ color: p().danger }} />
                          </View>
                        </If>
                      </View>
                    );
                  }}
                </Each>
              </View>
            )}
          </If>
        </View>

        {/* Section C: 快捷项目入口 */}
        <If when={projects().length > 0}>
          {() => (
            <View testID="tray-projects-section" style={{ gap: TRAY_SPACING.cluster }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: TRAY_SPACING.cluster }}>
                <Text
                  style={{
                    fontFamily: FONT_SANS,
                    fontSize: TYPE.micro,
                    lineHeight: 16,
                    fontWeight: 600,
                    color: p().graphite,
                  }}
                >
                  {tr("快捷项目")}
                </Text>
                <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.micro, lineHeight: 16, color: p().mist }}>
                  {tr("点击新建对话")}
                </Text>
              </View>
              <View testID="tray-projects-list" style={{ flexDirection: "row", flexWrap: "wrap", gap: TRAY_SPACING.cluster }}>
                <Each of={projects()} key={(project) => project.id}>
                  {(getProject) => {
                    const project = getProject;
                    const active = () => wb.selectedProjectId() === project().id;
                    return (
                      <View
                        testID={`tray-project-${project().id}`}
                        role="button"
                        focusable
                        accessible
                        accessibilityLabel={tr("在项目 %{name} 中新建对话", { name: project().name })}
                        onPress={() => handleNewProjectChat(project())}
                        style={{
                          height: CONTROL.sm,
                          paddingHorizontal: SPACE.sm,
                          borderRadius: RADIUS.control,
                          borderCurve: "continuous",
                          borderWidth: 1,
                          borderColor: active() ? p().accentBorder : p().hairlineStrong,
                          backgroundColor: active() ? p().accentSoft : p().canvas,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: TRAY_SPACING.atom,
                          maxWidth: 148,
                          cursor: "pointer",
                          ...EASE_OUT,
                        }}
                        hoverStyle={{
                          backgroundColor: p().ash,
                          borderColor: p().hairlineBold,
                        }}
                        focusVisibleStyle={{
                          borderColor: p().brand,
                        }}
                      >
                        <Icon icon={Folder} size={12} style={{ color: active() ? p().ink : p().graphite }} />
                        <Text
                          style={{
                            fontFamily: FONT_SANS,
                            fontSize: TYPE.caption,
                            lineHeight: 16,
                            fontWeight: active() ? 600 : 500,
                            color: active() ? p().inkStrong : p().charcoal,
                            numberOfLines: 1,
                          }}
                        >
                          {project().name}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          )}
        </If>

        {/* Section D: 本地目录快捷入口 */}
        <View testID="tray-dirs-section" style={{ gap: TRAY_SPACING.cluster }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: TRAY_SPACING.cluster }}>
            <Text
              style={{
                fontFamily: FONT_SANS,
                fontSize: TYPE.micro,
                lineHeight: 16,
                fontWeight: 600,
                color: p().graphite,
              }}
            >
              {tr("本地目录")}
            </Text>
            <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.micro, lineHeight: 16, color: p().mist }}>
              {tr("文件管理器打开")}
            </Text>
          </View>
          <View testID="tray-dirs-list" style={{ flexDirection: "row", gap: TRAY_SPACING.cluster }}>
            <DirectoryChip
              p={p()}
              testID="tray-dir-data"
              icon={FolderOpen}
              label={tr("数据目录")}
              accessibilityLabel={tr("打开数据目录")}
              onPress={() => handleOpenAppDir("data")}
            />
            <DirectoryChip
              p={p()}
              testID="tray-dir-install"
              icon={PackageCheck}
              label={tr("安装目录")}
              accessibilityLabel={tr("打开安装目录")}
              onPress={() => handleOpenAppDir("install")}
            />
            <DirectoryChip
              p={p()}
              testID="tray-dir-pi"
              icon={Terminal}
              label={tr("pi 配置")}
              accessibilityLabel={tr("打开 pi 配置目录")}
              onPress={() => handleOpenAppDir("piAgent")}
            />
          </View>
        </View>
      </View>

      {/* Zone 3: 底部实用工具栏 */}
      <View
        testID="tray-footer"
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: TRAY_SPACING.cluster,
          paddingHorizontal: TRAY_SPACING.shellPadX,
          paddingVertical: SPACE.sm,
          backgroundColor: p().canvasRaised,
          borderTopWidth: 1,
          borderColor: p().hairline,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: TRAY_SPACING.atom }}>
          <Text
            testID="tray-version"
            style={{
              fontFamily: FONT_SANS,
              fontSize: TYPE.micro,
              lineHeight: 16,
              color: p().mist,
              fontVariant: TABULAR_NUMS,
            }}
          >
            v{wb.updater.status()?.currentVersion ?? wb.info()?.version ?? "—"}
          </Text>
          <FooterAction
            p={p()}
            testID="tray-action-settings"
            icon={Settings}
            label={tr("设置")}
            onPress={() => handleOpenSettings()}
          />
          <FooterAction
            p={p()}
            testID="tray-action-update"
            icon={RefreshCw}
            label={updateAvailable() ? tr("有新版本") : tr("检查更新")}
            badgeDot={updateAvailable()}
            onPress={() => handleOpenSettings("update")}
          />
        </View>
        <FooterAction
          p={p()}
          testID="tray-action-quit"
          icon={Power}
          label={tr("退出")}
          danger
          onPress={actions.quitApp}
        />
      </View>
    </View>
  );
}
