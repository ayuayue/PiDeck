import { createMotion, Image, keymap, signal, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup, TitleBar, Toast } from "nsh/base";
import markDark from "../assets/pideck-mark-dark.svg";
import markLight from "../assets/pideck-mark-light.svg";
import { Icon } from "./icon";
import {
  Check,
  CircleAlert,
  Columns2,
  Info,
  PanelRight,
  Search,
} from "nsh-icon-lucide";
import { ChatView, isSelectedSessionReadOnly } from "./ChatView";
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
import { GAP, SPACE, BRIGHT_WHITE, CONTROL, DARK, EASE_OUT, FONT_SANS, LIGHT, PARCHMENT, RADIUS, TYPE } from "./theme";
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
              {label()}
            </Text>
          </View>
        );
      }}
    </If>
  );
}

function ToastBanner(props: { wb: Workbench; p: Palette; scheme: "light" | "dark" }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const toast = () => wb.toast();
  const enter = createMotion({ enter: "fadeInUp", duration: 220, easing: [0.2, 0.8, 0.2, 1] });
  const toastBg = () => (scheme === "dark" ? p.ashHover : p.inkStrong);
  const toastFg = () => (scheme === "dark" ? p.inkStrong : p.paper);
  const tone = () => toast()?.tone ?? "info";
  const icon = () => (tone() === "danger" ? CircleAlert : tone() === "success" ? Check : Info);
  // Toast 在浅色/深色下都使用深色底，所以图标始终用浅色高亮。
  const iconFg = () =>
    tone() === "danger" ? "#ffb4a8" : tone() === "success" ? "#86efac" : "#93c5fd";
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 104,
        alignItems: "center",
        pointerEvents: "none",
      }}
    >
      <Toast
        role="status"
        accessibilityLabel={toast()?.text ?? ""}
        style={{
          ...enter.style,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          backgroundColor: toastBg(),
          borderWidth: scheme === "dark" ? 1 : 0,
          borderColor: p.hairlineStrong,
          borderRadius: 12,
          borderCurve: "continuous",
          paddingHorizontal: SPACE.md,
          paddingVertical: SPACE.sm,
          boxShadow: p.shadowPopover,
        }}
      >
        <View
          style={{
            width: 20,
            height: 20,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: scheme === "dark" ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.10)",
            flexShrink: 0,
          }}
        >
          <Icon icon={icon()} size={13} style={{ color: iconFg() }} />
        </View>
        <Text style={{ fontSize: 12.5, lineHeight: 18, fontWeight: 500, color: toastFg() }}>
          {toast()?.text ?? ""}
        </Text>
      </Toast>
    </View>
  );
}

function ShellBody(props: { wb: Workbench; p: Palette; scheme: "light" | "dark" }) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const leftSize = signal(256);
  const editorSize = signal(460);
  const rightSize = signal(320);
  const project = wb.selectedProject;
  const session = wb.selectedSession;
  const view = wb.view;
  const crumb = () =>
    view() === "session"
      ? `${project()?.name ?? "未归属项目"} / ${session()?.title ?? ""}`
      : view() === "new"
        ? `${project()?.name ?? "未归属项目"} / ${wb.newSessionTitle()}`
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
      "mod+w": () => wb.closeActiveSessionTab(),
      "mod+1": () => wb.setScope("activity"),
      "mod+2": () => wb.setScope("chat"),
      "mod+3": () => wb.setScope("projects"),
      "mod+,": () => {
        wb.paletteOpen.set(false);
        wb.picker.set(null);
        if (!wb.settingsOpen()) wb.settingsCategory.set("general");
        wb.settingsOpen.set(!wb.settingsOpen());
      },
    },
    { when: "always" },
  );

  return (
    <View
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
        minWidth: 0,
        flexDirection: "column",
        backgroundColor: p.canvas,
      }}
    >
      {/* 自绘标题栏：系统按钮由 NSH 绘制，TitleBar 自动避让 */}
      <TitleBar
        style={{
          height: 42,
          minHeight: 42,
          flexShrink: 0,
          backgroundColor: p.rail,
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
          accessibilityLabel="回到项目总览"
          tooltip={tip(p, "回到项目总览")}
          onPress={() => wb.goHome()}
          style={{
            height: CONTROL.sm,
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.tight,
            paddingHorizontal: SPACE.xs,
            marginLeft: -SPACE.xs,
            borderRadius: RADIUS.control,
            borderCurve: "continuous",
            flexShrink: 0,
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Image
            src={scheme === "dark" ? markDark : markLight}
            style={{ width: 18, height: 18, objectFit: "contain", flexShrink: 0 }}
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
          <TopSessionStatus wb={wb} p={p} scheme={scheme} />
        </View>

        {/* 命令面板触发 */}
        <View
          role="button"
          accessible
          accessibilityLabel="打开命令面板"
          tooltip={tip(p, "命令面板 (Ctrl+K)")}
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
            命令
          </Text>
          <Kbd p={p}>Ctrl K</Kbd>
        </View>

        <View
          role="button"
          accessible
          accessibilityLabel={wb.editorPane.open() ? "关闭分屏编辑器" : "打开分屏编辑器"}
          tooltip={tip(p, "分屏编辑器 (Ctrl+E)")}
          onPress={() => wb.toggleEditorPane()}
          style={{
            height: CONTROL.sm,
            minWidth: CONTROL.sm,
            paddingHorizontal: wb.editorPane.tabs().length > 0 ? SPACE.xs : 0,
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
          <If when={wb.editorPane.tabs().length > 0}>
            <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, color: wb.editorPane.open() ? p.inkStrong : p.slate, fontVariant: ["tabular-nums"] }}>
              {wb.editorPane.tabs().length}
            </Text>
          </If>
        </View>

        <View
          role="button"
          accessible
          accessibilityLabel={wb.drawerOpen() ? "关闭右侧抽屉" : "打开右侧抽屉"}
          tooltip={tip(p, "上下文 / 文件 / Git / 终端 (Ctrl+B)")}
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

      {/* 三栏工作台 */}
      <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        <ResizablePanelGroup
          axis="horizontal"
          handleStyle={{ backgroundColor: p.hairline }}
          handleAccessibilityLabel="调整面板宽度"
          style={{ flex: 1, width: "100%", height: "100%" }}
        >
          <ResizablePanel
            size={leftSize()}
            minSize={204}
            maxSize={340}
            fixed
            onResize={({ size }) => leftSize.set(size)}
            style={{ minHeight: 0, backgroundColor: p.rail }}
          >
            <Sidebar wb={wb} p={p} scheme={scheme} />
          </ResizablePanel>

          <ResizablePanel minSize={340} style={{ minHeight: 0, backgroundColor: p.canvas }}>
            <ChatView wb={wb} p={p} scheme={scheme} />
          </ResizablePanel>

          <ResizablePanel
            size={editorSize()}
            minSize={300}
            maxSize={960}
            visible={wb.editorPane.open()}
            onResize={({ size }) => editorSize.set(size)}
            style={{ minHeight: 0, backgroundColor: p.paper }}
          >
            <EditorPane wb={wb} p={p} />
          </ResizablePanel>

          <ResizablePanel
            size={rightSize()}
            minSize={264}
            maxSize={520}
            visible={wb.drawerOpen()}
            onResize={({ size }) => rightSize.set(size)}
            style={{ minHeight: 0, backgroundColor: p.canvasRaised }}
          >
            <Drawer wb={wb} p={p} />
          </ResizablePanel>
        </ResizablePanelGroup>
      </View>

      {/* 轻提示：官方 Toast 语义 + 入场动效 */}
      <If when={wb.toast() !== null}>
        {() => <ToastBanner wb={wb} p={p} scheme={scheme} />}
      </If>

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
        {() => <SettingsModal wb={wb} p={p} scheme={scheme} />}
      </If>
      <If when={wb.editors.pickerRequest() !== null}>
        {() => <EditorPickerModal wb={wb} p={p} />}
      </If>
      <If when={wb.goalDialog() !== null}>
        {() => <GoalDialog wb={wb} p={p} />}
      </If>
      <ImageLightbox wb={wb} p={p} />
    </View>
  );
}

/**
 * 顶层外壳：按当前配色方案挂载对应的调色板子树。
 * 切主题时整棵树重建，保证所有颜色来自同一套 palette，不依赖深层 props 响应式刷新。
 */
export function AppShell(props: { wb: Workbench }) {
  return (
    <If
      when={props.wb.theme() === "dark"}
      else={
        <If
          when={props.wb.theme() === "parchment"}
          else={
            <If
              when={props.wb.theme() === "light"}
              else={<ShellBody wb={props.wb} p={BRIGHT_WHITE} scheme="light" />}
            >
              {() => <ShellBody wb={props.wb} p={LIGHT} scheme="light" />}
            </If>
          }
        >
          {() => <ShellBody wb={props.wb} p={PARCHMENT} scheme="light" />}
        </If>
      }
    >
      {() => <ShellBody wb={props.wb} p={DARK} scheme="dark" />}
    </If>
  );
}