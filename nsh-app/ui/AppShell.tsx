import { createMotion, Image, keymap, signal, Text, View } from "nsh";
import { ResizablePanel, ResizablePanelGroup, TitleBar, Toast } from "nsh/base";
import wordmarkFont from "../assets/fonts/DepartureMono-Regular.woff2";
import markDark from "../assets/pideck-mark-dark.svg";
import markLight from "../assets/pideck-mark-light.svg";
import { Icon } from "./icon";
import {
  Check,
  CircleAlert,
  Info,
  Moon,
  PanelRight,
  Search,
  Settings,
  Sun,
} from "nsh-icon-lucide";
import { ChatView } from "./ChatView";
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
import { DARK, EASE_OUT, FONT_MONO, FONT_SANS, LIGHT } from "./theme";
import type { Workbench } from "./workbench";
import { Kbd, tip } from "./widgets";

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
          gap: 8,
          backgroundColor: toastBg(),
          borderWidth: scheme === "dark" ? 1 : 0,
          borderColor: p.hairlineStrong,
          borderRadius: 12,
          borderCurve: "continuous",
          paddingHorizontal: 12,
          paddingVertical: 8,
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
  const rightSize = signal(320);
  const project = wb.selectedProject;
  const session = wb.selectedSession;
  const view = wb.view;
  const crumb = () =>
    view() === "session"
      ? `${project()?.name ?? "未归属项目"} / ${session()?.title ?? ""}`
      : view() === "new"
        ? `${project()?.name ?? "未归属项目"} / 新会话`
        : project()?.name ?? "PiDeck";

  // 应用级快捷键：即使焦点在 Composer 输入框里也生效。
  keymap.bind(
    {
      "mod+k": () => wb.paletteOpen.set(!wb.paletteOpen()),
      "mod+f": () => {
        if (wb.view() === "session" && wb.selectedSessionId()) {
          wb.chatSearchOpen.set(!wb.chatSearchOpen());
        }
      },
      "mod+b": () => wb.toggleDrawer(),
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
            gap: 6,
            paddingLeft: 14,
            paddingRight: 10,
          }}
        >
        <View
          role="button"
          accessible
          accessibilityLabel="回到项目总览"
          tooltip={tip(p, "回到项目总览")}
          onPress={() => wb.goHome()}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            paddingHorizontal: 6,
            paddingVertical: 4,
            marginLeft: -6,
            borderRadius: 7,
            borderCurve: "continuous",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Image
            src={scheme === "dark" ? markDark : markLight}
            style={{ width: 17, height: 17, objectFit: "contain" }}
          />
          <Text
            style={{
              fontSize: 13.5,
              lineHeight: 17,
              fontWeight: 700,
              letterSpacing: -0.2,
              color: p.inkStrong,
              fontFamily: wordmarkFont,
            }}
          >
            PiDeck
          </Text>
          <View
            style={{
              paddingHorizontal: 5,
              paddingVertical: 1,
              borderRadius: 4,
              borderCurve: "continuous",
              backgroundColor: p.ash,
            }}
          >
            <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 500, color: p.graphite, fontFamily: FONT_MONO }}>
              nsh
            </Text>
          </View>
        </View>

        <View style={{ width: 1, height: 13, backgroundColor: p.hairlineStrong, marginHorizontal: 2, flexShrink: 0 }} />

        <View style={{ flex: 1, minWidth: 0, paddingLeft: 2 }}>
          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, letterSpacing: -0.1, color: p.graphite, fontFamily: FONT_SANS, numberOfLines: 1 }}>
            {crumb()}
          </Text>
        </View>

        {/* 命令面板触发 */}
        <View
          role="button"
          accessible
          accessibilityLabel="打开命令面板"
          tooltip={tip(p, "命令面板 (Ctrl+K)")}
          onPress={() => wb.paletteOpen.set(true)}
          style={{
            height: 28,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            paddingLeft: 10,
            paddingRight: 6,
            borderRadius: 7,
            borderCurve: "continuous",
            backgroundColor: p.ash,
            borderWidth: 1,
            borderColor: p.hairline,
            marginRight: 2,
            flexShrink: 0,
            ...EASE_OUT,
          }}
          hoverStyle={{ borderColor: p.hairlineStrong, backgroundColor: p.paper }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Search} size={12} style={{ color: p.graphite }} />
          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.slate, fontFamily: FONT_SANS }}>命令</Text>
          <Kbd p={p}>Ctrl K</Kbd>
        </View>

        {/* 设置入口 */}
        <View
          role="button"
          accessible
          accessibilityLabel="打开设置"
          tooltip={tip(p, "设置 (Ctrl+,)")}
          onPress={() => {
            wb.paletteOpen.set(false);
            wb.picker.set(null);
            wb.settingsCategory.set("general");
            wb.settingsOpen.set(true);
          }}
          style={{
            width: 28,
            height: 28,
            borderRadius: 7,
            borderCurve: "continuous",
            alignItems: "center",
            justifyContent: "center",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={Settings} size={14.5} style={{ color: p.graphite }} />
        </View>

        <View
          role="button"
          accessible
          accessibilityLabel="切换主题"
          tooltip={tip(p, scheme === "dark" ? "切换到浅色主题" : "切换到深色主题")}
          onPress={() => wb.toggleTheme()}
          style={{
            width: 28,
            height: 28,
            borderRadius: 7,
            borderCurve: "continuous",
            alignItems: "center",
            justifyContent: "center",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={scheme === "dark" ? Sun : Moon} size={14.5} style={{ color: p.graphite }} />
        </View>

        <View
          role="button"
          accessible
          accessibilityLabel={wb.drawerOpen() ? "关闭右侧抽屉" : "打开右侧抽屉"}
          tooltip={tip(p, "文件 / Git / 上下文 (Ctrl+B)")}
          onPress={() => wb.toggleDrawer()}
          style={{
            width: 28,
            height: 28,
            borderRadius: 7,
            borderCurve: "continuous",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: wb.drawerOpen() ? p.ashHover : "transparent",
            ...EASE_OUT,
          }}
          hoverStyle={{ backgroundColor: p.ashHover }}
          activeStyle={{ backgroundColor: p.ashActive }}
        >
          <Icon icon={PanelRight} size={14.5} style={{ color: wb.drawerOpen() ? p.inkStrong : p.graphite }} />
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
            <Sidebar wb={wb} p={p} />
          </ResizablePanel>

          <ResizablePanel minSize={420} style={{ minHeight: 0, backgroundColor: p.canvas }}>
            <ChatView wb={wb} p={p} scheme={scheme} />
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
      when={props.wb.scheme() === "dark"}
      else={<ShellBody wb={props.wb} p={LIGHT} scheme="light" />}
    >
      {() => <ShellBody wb={props.wb} p={DARK} scheme="dark" />}
    </If>
  );
}