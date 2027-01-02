import { tr } from './i18n';
import { effect, Image, keymap, linkedSignal, signal, Text, View } from "nsh";
import { Button, ResizablePanel, ResizablePanelGroup, TitleBar } from "nsh/base";
import type { AgentApiPending } from "./api";
import appIcon from "../assets/pideck-app-icon.png";
import { Icon } from "./icon";
import {
  Columns2,
  PanelRight,
  RotateCcw,
  Search,
} from "nsh-icon-lucide";
import { NotificationCards } from "./NotificationCards";
import { ChatView } from "./ChatView";
import { isSelectedSessionReadOnly } from "./sessionAccess";
import { ExtensionView } from "./plugins/ExtensionView";
import { runPluginAction } from "./plugins/actions";
import { EditorPane } from "./EditorPane";
import { EditorPickerModal } from "./EditorPickerModal";
import { GoalDialog } from "./GoalPanel";
import { ImageLightbox } from "./ImageLightbox";
import { SettingsModal } from "./SettingsModal";
import {
  CommandPalette,
  ModelPicker,
  ProjectPicker,
  ThinkingPicker,
} from "./CommandPalette";
import { Drawer } from "./Drawer";
import { Sidebar } from "./Sidebar";
import type { Palette } from "./theme";
import { GAP, LAYOUT, SPACE, CONTROL, EASE_OUT, FONT_SANS, RADIUS, TABULAR_NUMS, TYPE } from "./theme";
import type { Workbench } from "./workbench";
import { Dot, Kbd, tip } from "./widgets";

/** 顶部标题栏内的当前会话状态胶囊（运行中 / 启动中 / 发送中 / 已完成 / 启动失败 / 只读）。 */
function TopSessionStatus(props: { wb: Workbench; p: Palette; scheme: "light" | "dark" }) {
  const { wb, p, scheme } = props;
  const readOnly = () => isSelectedSessionReadOnly(wb);
  const state = () => wb.activeViewIndicator();
  const visible = () => readOnly() || state() !== "none";

  return (
    <If when={visible()}>
      {() => {
        const st = () => state();
        const isReadOnly = () => readOnly();
        const dot = () =>
          isReadOnly()
            ? null
            : st() === "running"
              ? p.statusRunning
              : st() === "completed"
                ? p.info
                : st() === "failed"
                  ? p.danger
                  : null;
        const bg = () =>
          isReadOnly()
            ? p.ash
            : st() === "running"
              ? p.warningBg
              : st() === "completed"
                ? scheme === "dark"
                  ? "rgba(96,165,250,0.14)"
                  : "rgba(37,99,235,0.08)"
                : st() === "failed"
                  ? p.dangerBg
                  : p.ash;
        const border = () =>
          isReadOnly()
            ? p.hairlineStrong
            : st() === "running"
              ? p.warningBorder
              : st() === "completed"
                ? scheme === "dark"
                  ? "rgba(96,165,250,0.28)"
                  : "rgba(37,99,235,0.20)"
                : st() === "failed"
                  ? scheme === "dark"
                    ? "rgba(248,113,113,0.32)"
                    : "rgba(220,38,38,0.22)"
                  : p.hairline;
        const fg = () =>
          isReadOnly()
            ? p.slate
            : st() === "running"
              ? p.warning
              : st() === "completed"
                ? p.info
                : st() === "failed"
                  ? p.danger
                  : p.graphite;
        const label = () =>
          isReadOnly()
            ? "只读"
            : st() === "running"
              ? wb.chat.streaming() || wb.chat.compacting()
                ? "运行中"
                : wb.chat.preparing()
                  ? "启动中"
                  : "发送中"
              : st() === "failed"
                ? "启动失败"
                : "已完成";
        return (
          <View
            testID="titlebar-session-status"
            style={{
              height: 22,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.tight,
              paddingHorizontal: SPACE.sm,
              borderRadius: RADIUS.pill,
              borderWidth: 1,
              borderColor: border(),
              backgroundColor: bg(),
              flexShrink: 0,
              ...EASE_OUT,
            }}
          >
            <If when={dot() !== null}>
              {() => <Dot color={dot()!} size={6} pulse={st() === "running"} />}
            </If>
            <Text
              style={{
                fontSize: TYPE.micro,
                lineHeight: 14,
                fontWeight: 600,
                fontFamily: FONT_SANS,
                color: fg(),
              }}
            >
              {tr(label())}
            </Text>
          </View>
        );
      }}
    </If>
  );
}

// 设置页自行读取审批详情；关闭后立即重查摘要，不让旧请求覆盖审批或撤销结果。
function watchAgentPending(wb: Workbench) {
  const pending = linkedSignal<AgentApiPending | null>(() => {
    void wb.settingsOpen();
    return null;
  });
  let reading = Promise.resolve();
  effect(() => {
    if (wb.settingsOpen()) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (stopped) return;
      try {
        const next = await wb.api.agentApiPending();
        if (stopped) return;
        if (next.pendingCount !== (pending()?.pendingCount ?? 0) || next.grantId !== pending()?.grantId) {
          pending.set(next.pendingCount > 0 ? next : null);
        }
      } catch {
        // 短暂通信失败不弹通知，等待下一次轮询。
      }
      if (!stopped) timer = setTimeout(() => { reading = refresh(); }, 3000);
    }
    reading = reading.then(refresh);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  });
  return pending;
}

function ShellBody(props: { wb: Workbench; p: Palette; scheme: "light" | "dark"; pending: () => AgentApiPending | null }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const pending = props.pending;
  const pendingLabel = () => tr("Agent 委派待审 %{count} 项", { count: pending()?.pendingCount ?? 0 });
  let reviewGrant: string | undefined;
  function takeReviewGrant() {
    const id = reviewGrant;
    reviewGrant = undefined;
    return id;
  }
  const leftSize = signal(256);
  const editorSize = signal(460);
  const rightSize = signal(320);
  const panelWidth = signal(0);
  const chatMin = 420;
  const editorMin = 300;
  const drawerMin = 264;
  // 四栏放不下时临时让出导航栏，避免右侧操作被裁掉。
  const showSidebar = () => wb.plugins.profiles.current().sidebar &&
    (!wb.editorPane.open() || !wb.drawerOpen() || !panelWidth() ||
      panelWidth() >= leftSize() + chatMin + editorMin + drawerMin + 3);
  const project = wb.selectedProject;
  const session = wb.selectedSession;
  const view = wb.view;
  const crumb = () =>
    view() === "session"
      ? `${project()?.name ?? tr("未归属项目")} / ${session()?.title ?? ""}`
      : view() === "new"
        ? `${project()?.name ?? tr("未归属项目")} / ${wb.newSessionTitle()}`
        : project()?.name ?? "PiDeck";

  // 应用级快捷键：即使焦点在 Composer 输入框里也生效。
  keymap.bind(
    {
      "mod+k": () => wb.paletteOpen.set(!wb.paletteOpen()),
      "mod+shift+g": () => {
        if (wb.selectedProjectId() || wb.selectedSessionId()) {
          wb.paletteOpen.set(false);
          wb.picker.set(null);
          wb.openGoalDialog();
        }
      },
      "mod+f": () => {
        if (wb.view() === "session" && wb.selectedSessionId()) {
          wb.chatSearchOpen.set(!wb.chatSearchOpen());
        }
      },
      "mod+b": () => wb.toggleDrawer(),
      "mod+e": () => wb.toggleEditorPane(),
      "mod+n": () => {
        if (wb.selectedProjectId()) {
          wb.picker.set(null);
          wb.paletteOpen.set(false);
          void wb.startNewSession();
        }
      },
      "mod+p": () => {
        if (wb.projects().length > 0) {
          wb.paletteOpen.set(false);
          wb.picker.set("project");
        }
      },
      "ctrl+tab": () => wb.cycleSessionTab(1),
      "ctrl+shift+tab": () => wb.cycleSessionTab(-1),
      "mod+w": () => wb.plugins.extensions.surface()?.mode === "page" ? wb.plugins.extensions.close() : wb.closeActiveSessionTab(),
      "mod+1": () => wb.setScope("activity"),
      "mod+2": () => wb.setScope("chat"),
      "mod+3": () => wb.setScope("projects"),
      "mod+,": () => {
        wb.paletteOpen.set(false);
        wb.picker.set(null);
        if (wb.settingsOpen()) wb.settingsOpen.set(false);
        else wb.openSettings();
      },
    },
    { when: "always" },
  );
  effect(() => {
    if (wb.settingsOpen() || wb.paletteOpen() || wb.picker() || wb.goalDialog() || wb.chat.dialog() ||
        wb.editors.pickerRequest() || wb.lightbox.images().length) return;
    const { shortcuts } = wb.plugins.extensions;
    const bindings = [...shortcuts().keys()].map(shortcut => keymap.bind(shortcut, () => {
      const key = shortcuts().get(shortcut);
      if (key === null) wb.showToast(tr("插件快捷键冲突，请调整清单中的快捷键"), "info");
      else if (key) void runPluginAction(wb, key);
    }));
    return () => { for (const off of bindings) off(); };
  });

  return (
    <View
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
        flexDirection: "column",
        backgroundColor: "transparent",
      }}
    >
      <Each of={wb.plugins.backgroundSrc() ? [wb.plugins.backgroundSrc()] : []} key={(src) => src}>
        {(src) => (
          <View testID="interface-background" style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, pointerEvents: "none",
            opacity: (100 - wb.plugins.active().transparency) / 100 }}>
            <Image src={src()} fadeDuration={0} onError={() => wb.plugins.rejectBackground(src())}
              style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </View>
        )}
      </Each>
      {/* 自绘标题栏：系统按钮由 NSH 绘制，TitleBar 自动避让 */}
      <TitleBar
        style={{
          height: LAYOUT.titleBarHeight,
          minHeight: LAYOUT.titleBarHeight,
          flexShrink: 0,
          backgroundColor: `color-mix(in srgb, ${p.rail} 84%, transparent)`,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <View
          style={{
            flex: 1,
            height: "100%",
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.related,
            paddingLeft: SPACE.md,
            paddingRight: SPACE.sm,
          }}
        >
        <View
          role="button"
          accessible
          accessibilityLabel={tr("回到项目总览")}
          tooltip={tip(p, tr("回到项目总览"))}
          onPress={() => wb.goHome()}
          style={{
            height: CONTROL.sm,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            flexShrink: 0,
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Image
            src={appIcon}
            style={{ width: 22, height: 22, objectFit: "contain", flexShrink: 0 }}
          />
          <Text
            style={{
              fontSize: 13,
              lineHeight: 16,
              fontWeight: 650,
              letterSpacing: -0.28,
              color: p.inkStrong,
              fontFamily: FONT_SANS,
            }}
          >
            PiDeck
          </Text>
        </View>

        <View style={{ width: 1, height: 14, backgroundColor: p.hairlineStrong, flexShrink: 0 }} />

        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related }}>
          <Text
            style={{
              flexShrink: 1,
              fontSize: 12,
              lineHeight: 16,
              fontWeight: 500,
              letterSpacing: -0.1,
              color: p.graphite,
              fontFamily: FONT_SANS,
              numberOfLines: 1,
            }}
          >
            {crumb()}
          </Text>
          <If when={!!wb.plugins.active().titleBadge}>
            <Text style={{ fontSize: TYPE.micro, color: p.slate, numberOfLines: 1, flexShrink: 1 }}>{wb.plugins.active().titleBadge}</Text>
          </If>
          <TopSessionStatus wb={wb} p={p} scheme={scheme} />
        </View>

        <If when={!!pending()}>
          <Button testID="agent-api-pending" accessibilityLabel={pendingLabel()}
            onPress={() => {
              reviewGrant = pending()?.grantId;
              wb.openSettings("resources");
            }}
            style={{ height: CONTROL.sm, paddingHorizontal: SPACE.sm, justifyContent: "center", flexShrink: 0,
              borderRadius: RADIUS.control, borderCurve: "continuous", borderWidth: 1, borderColor: p.warningBorder,
              backgroundColor: p.warningBg, ...EASE_OUT }}
            hoverStyle={{ borderColor: p.warning }} focusVisibleStyle={{ borderColor: p.inkStrong }}
            activeStyle={{ backgroundColor: p.ashActive }}>
            <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, fontWeight: 600, color: p.warning, fontVariant: TABULAR_NUMS }}>
              {pendingLabel()}
            </Text>
          </Button>
        </If>

        <If when={wb.plugins.profiles.current().id !== "default"}>
          {() => <View role="button" accessible focusable accessibilityLabel={tr("恢复常规工作台")}
            tooltip={tip(p, tr("恢复常规工作台"))} onPress={() => wb.plugins.profiles.select("default", wb.drawerOpen)}
            style={{ height: CONTROL.sm, gap: GAP.tight, flexDirection: "row", alignItems: "center", paddingHorizontal: SPACE.sm,
              borderRadius: RADIUS.control, backgroundColor: p.ash }}
            hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.ashHover }}>
            <Icon icon={RotateCcw} size={TYPE.control} style={{ color: p.slate }} />
            <Text style={{ fontSize: TYPE.caption, color: p.charcoal }}>{tr(wb.plugins.profiles.current().label)}</Text>
          </View>}
        </If>
        {/* 命令面板触发 */}
        <View
          role="button"
          accessible
          accessibilityLabel={tr("打开命令面板")}
          tooltip={tip(p, tr("命令面板 (Ctrl+K)"))}
          onPress={() => wb.paletteOpen.set(true)}
          style={{
            height: CONTROL.sm,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingLeft: SPACE.sm,
            paddingRight: SPACE.xs,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            backgroundColor: p.ash,
            borderWidth: 1,
            borderColor: p.hairline,
            flexShrink: 0,
            ...EASE_OUT,
          }}
          hoverStyle={{ borderColor: p.hairlineStrong, backgroundColor: p.paper }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Search} size={13} style={{ color: p.graphite, flexShrink: 0 }} />
          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS }}>
            {tr('命令')}
          </Text>
          <Kbd p={p}>Ctrl K</Kbd>
        </View>

        <View
          testID="titlebar-editor-toggle"
          role="button"
          accessible
          accessibilityLabel={tr(wb.editorPane.open() ? "关闭分屏编辑器" : "打开分屏编辑器")}
          tooltip={tip(p, tr("分屏编辑器 (Ctrl+E)"))}
          onPress={() => wb.toggleEditorPane()}
          style={{
            height: CONTROL.sm,
            minWidth: CONTROL.sm,
            paddingHorizontal: wb.editorPane.open() && wb.editorPane.tabs().length > 0 ? SPACE.xs : 0,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: GAP.tight,
            backgroundColor: wb.editorPane.open() ? p.ashHover : "transparent",
            flexShrink: 0,
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Columns2} size={14} style={{ color: wb.editorPane.open() ? p.inkStrong : p.graphite }} />
          <If when={wb.editorPane.open() && wb.editorPane.tabs().length > 0}>
            <Text testID="titlebar-editor-count" style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, color: wb.editorPane.open() ? p.inkStrong : p.slate, fontVariant: ["tabular-nums"] }}>
              {wb.editorPane.tabs().length}
            </Text>
          </If>
        </View>

        <View
          role="button"
          accessible
          accessibilityLabel={tr(wb.drawerOpen() ? "关闭右侧抽屉" : "打开右侧抽屉")}
          tooltip={tip(p, tr("上下文 / 文件 / Git / 终端 (Ctrl+B)"))}
          onPress={() => wb.toggleDrawer()}
          style={{
            width: CONTROL.sm,
            height: CONTROL.sm,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: wb.drawerOpen() ? p.ashHover : "transparent",
            flexShrink: 0,
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={PanelRight} size={14} style={{ color: wb.drawerOpen() ? p.inkStrong : p.graphite }} />
        </View>
        </View>
      </TitleBar>

      <View onLayout={(event) => panelWidth.set(event.bounds.size.width)} style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        <ResizablePanelGroup
          axis="horizontal"
          handleStyle={{ backgroundColor: p.hairline }}
          handleAccessibilityLabel={tr("调整面板宽度")}
          style={{ flex: 1, width: "100%", height: "100%" }}
        >
          <ResizablePanel
            visible={showSidebar()}
            size={leftSize()}
            minSize={204}
            maxSize={340}
            fixed
            onResize={({ size }) => leftSize.set(size)}
            style={{ minHeight: 0, backgroundColor: `color-mix(in srgb, ${p.rail} 84%, transparent)` }}
          >
            <Sidebar wb={wb} p={p} scheme={scheme} />
          </ResizablePanel>

          <ResizablePanel minSize={chatMin} style={{ minHeight: 0, backgroundColor: `color-mix(in srgb, ${p.canvas} 84%, transparent)` }}>
            <If when={wb.plugins.extensions.surface()?.mode === "page"} else={<ChatView wb={wb} p={p} scheme={scheme} />}>
              {() => <ExtensionView wb={wb} p={p} />}
            </If>
          </ResizablePanel>

          <ResizablePanel
            size={editorSize()}
            minSize={editorMin}
            maxSize={960}
            visible={wb.editorPane.open()}
            onResize={({ size }) => editorSize.set(size)}
            style={{ minHeight: 0, backgroundColor: `color-mix(in srgb, ${p.paper} 84%, transparent)` }}
          >
            <EditorPane wb={wb} p={p} />
          </ResizablePanel>

          <ResizablePanel
            size={rightSize()}
            minSize={drawerMin}
            maxSize={520}
            visible={wb.drawerOpen()}
            onResize={({ size }) => rightSize.set(size)}
            style={{ minHeight: 0, backgroundColor: `color-mix(in srgb, ${p.canvasRaised} 84%, transparent)` }}
          >
            <Drawer wb={wb} p={p} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </View>

      {/* 浮层：命令面板 / 项目 / 模型 / 思考强度 */}
      <If when={wb.paletteOpen()}>
        {() => <CommandPalette wb={wb} p={p} />}
      </If>
      <If when={wb.picker() === "project"}>
        {() => <ProjectPicker wb={wb} p={p} />}
      </If>
      <If when={wb.picker() === "model"}>
        {() => <ModelPicker wb={wb} p={p} />}
      </If>
      <If when={wb.picker() === "thinking"}>
        {() => <ThinkingPicker wb={wb} p={p} />}
      </If>
      <If when={wb.settingsOpen()}>
        {() => <SettingsModal wb={wb} p={p} scheme={scheme} takeReviewGrant={takeReviewGrant} />}
      </If>
      <If when={wb.editors.pickerRequest() !== null}>
        {() => <EditorPickerModal wb={wb} p={p} />}
      </If>
      <If when={wb.goalDialog() !== null}>
        {() => <GoalDialog wb={wb} p={p} />}
      </If>
      <ImageLightbox wb={wb} p={p} />
      <NotificationCards wb={wb} p={p} />
    </View>
  );
}

// Only palette changes remount static NSH style trees. Motion and badges keep focus and scroll.
export function AppShell(props: { wb: Workbench }) {
  const wb = props.wb;
  const pending = watchAgentPending(wb);
  return (
    <Each of={[wb.plugins.active()]} key={(item) => item.key}>
      {(item) => <ShellBody wb={wb} p={item().palette} scheme={wb.scheme()} pending={pending} />}
    </Each>
  );
}