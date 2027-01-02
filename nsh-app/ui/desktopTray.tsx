import { tr } from "./i18n";
import { appInfo, cleanup, effect, platform, type Bounds, type Point, type Size } from "nsh";
import {
  Application,
  currentWindow,
  displays,
  Tray,
  Window,
  type Display,
  type MenuItem,
  type TrayClickEvent,
  type TrayModule,
  type TrayOptions,
  type TrayTitleRun,
  type WindowRef,
} from "nsh/desktop";
// Windows 的 nsh 运行时会把 SVG 托盘图标按单色模板（依据 SystemUsesLightTheme）染色；
// 带不透明圆角底的 SVG 会被整块染成纯黑/纯白方块，因此非 macOS 平台必须使用彩色位图 PNG。
import trayColorIcon from "../assets/pideck-app-icon.png";
import trayTemplateIcon from "../assets/pideck-tray-template.svg";
import type { AppDirectoryKind } from "./api";
import { SPACE, THEME_OPTIONS, themeOption } from "./theme";
import {
  estimateTrayPopoverHeight,
  hasTrayUpdate,
  selectTrayProjects,
  selectTraySessions,
  TRAY_POPOVER_WIDTH,
  TrayPopover,
  type TrayActions,
} from "./TrayPopover";
import type { Workbench } from "./workbench";

export const TRAY_POPOVER_WINDOW_ID = "tray-popover";

export function selectTrayIcon(os: string) {
  return os === "macos" ? trayTemplateIcon : trayColorIcon;
}

// 普通关窗会先隐藏到托盘。Windows 开发基座收到系统关闭请求时，最后一个窗口真正关闭后应退出以便替换 EXE。
export function trayQuitMode(hideOnClose: boolean, os: string, appId: string | null) {
  if (os === "windows" && appId === "com.ayuayue.pideck-nsh.local") return "platform";
  return hideOnClose ? "explicit" : "platform";
}

type TrayApplicationApi = Pick<typeof Application, "quit" | "setQuitMode" | "on">;
type TrayWindowApi = Pick<typeof Window, "open" | "get">;

export interface DesktopTrayDeps {
  tray?: TrayModule;
  app?: TrayApplicationApi;
  winApi?: TrayWindowApi;
  mainWindow?: WindowRef;
  getDisplays?: () => Display[];
  os?: string;
}

export interface DesktopTrayController {
  /** 是否开启托盘（响应设置，默认 true）。 */
  enabled: () => boolean;
  /** 关闭主窗口时是否应隐藏到托盘（仅在 trayEnabled && closeToTray 同时为 true 时生效）。 */
  shouldHideOnClose: () => boolean;
  /** 主窗口当前是否可见。 */
  isWindowVisible: () => boolean;
  /** 显示并聚焦主窗口。 */
  showMainWindow: () => void;
  /** 隐藏主窗口到托盘。 */
  hideMainWindow: () => void;
  /** 切换主窗口显隐。 */
  toggleMainWindow: () => void;
  /** 打开或切换托盘速控浮窗。 */
  togglePopover: (anchor?: Bounds | null) => void;
  /** 关闭托盘速控浮窗。 */
  closePopover: () => void;
  /** 立即退出应用。 */
  quitApp: () => void;
}

function pointInsideBounds(point: Point, bounds: Bounds): boolean {
  return (
    point.x >= bounds.origin.x &&
    point.x <= bounds.origin.x + bounds.size.width &&
    point.y >= bounds.origin.y &&
    point.y <= bounds.origin.y + bounds.size.height
  );
}

function pickDisplayForAnchor(
  anchor: Bounds | null,
  list: readonly Display[],
  fallbackDisplay?: Display | null,
): Display | null {
  if (anchor && list.length > 0) {
    const center = {
      x: anchor.origin.x + anchor.size.width / 2,
      y: anchor.origin.y + anchor.size.height / 2,
    };
    const matched = list.find((d) => pointInsideBounds(center, d.bounds));
    if (matched) return matched;
  }
  if (fallbackDisplay) return fallbackDisplay;
  return list.find((d) => d.primary) ?? list[0] ?? null;
}

/**
 * 计算托盘速控浮窗屏幕坐标：
 * - 优先贴靠托盘图标所在边缘（底部任务栏在图标上方、顶部菜单栏在图标下方、左右任务栏贴侧边）；
 * - Linux 等不提供 `anchor` 时退回显示器安全区右下角（macOS 为右上角）；
 * - 严格钳制在 `visibleBounds` 安全区内（留 `SPACE.sm` 边距），永不越屏裁切。
 */
export function computeTrayPopoverOrigin(
  anchor: Bounds | null,
  allDisplays: readonly Display[],
  size: Size,
  os: string = platform.os,
  fallbackDisplay?: Display | null,
): Point | null {
  const display = pickDisplayForAnchor(anchor, allDisplays, fallbackDisplay);
  if (!display) return null;
  const full = display.bounds;
  const area = display.visibleBounds;
  const margin = SPACE.sm;
  const minX = area.origin.x + margin;
  const maxX = Math.max(minX, area.origin.x + area.size.width - size.width - margin);
  const minY = area.origin.y + margin;
  const maxY = Math.max(minY, area.origin.y + area.size.height - size.height - margin);
  const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(value)));

  if (!anchor) {
    const x = maxX;
    const y = os === "macos" ? minY : maxY;
    return { x, y };
  }

  const centerX = anchor.origin.x + anchor.size.width / 2;
  const centerY = anchor.origin.y + anchor.size.height / 2;
  const distTop = Math.abs(centerY - full.origin.y);
  const distBottom = Math.abs(full.origin.y + full.size.height - centerY);
  const distLeft = Math.abs(centerX - full.origin.x);
  const distRight = Math.abs(full.origin.x + full.size.width - centerX);
  const minEdge = Math.min(distTop, distBottom, distLeft, distRight);

  let rawX = centerX - size.width / 2;
  let rawY = maxY;

  if (minEdge === distTop) {
    rawY = Math.max(anchor.origin.y + anchor.size.height + margin, minY);
  } else if (minEdge === distBottom) {
    rawY = Math.min(anchor.origin.y - size.height - margin, maxY);
  } else if (minEdge === distLeft) {
    rawX = Math.max(anchor.origin.x + anchor.size.width + margin, minX);
    rawY = centerY - size.height / 2;
  } else {
    rawX = Math.min(anchor.origin.x - size.width - margin, maxX);
    rawY = centerY - size.height / 2;
  }

  return {
    x: clamp(rawX, minX, maxX),
    y: clamp(rawY, minY, maxY),
  };
}

export function trayVersion(wb: Workbench): string {
  return wb.updater.status()?.currentVersion ?? wb.info()?.version ?? "—";
}

/** 构造系统托盘右键原生菜单（供托盘直接展示与测试校验）。 */
export function buildTrayMenu(wb: Workbench, actions: TrayActions): (MenuItem | null | undefined | false)[] {
  const visible = actions.isWindowVisible();
  const version = trayVersion(wb);
  const runningCount = wb.runningSessionCount();
  const idleCount = wb.runtimes().filter((rt) => !rt.streaming).length;
  const recentSessions = selectTraySessions(wb, 5);
  const projects = selectTrayProjects(wb, 8);
  const currentTheme = wb.theme();
  const hasUpdate = hasTrayUpdate(wb);

  const wake = (fn: () => void) => () => {
    actions.closePopover();
    actions.showMainWindow();
    fn();
  };

  const sessionSubmenu: MenuItem[] = recentSessions.map((item) => ({
    label: `${item.running ? "● " : ""}${item.title}（${item.projectName}）`,
    onSelect: wake(() => {
      wb.openSession(item.session);
    }),
  }));

  const projectSubmenu: MenuItem[] = projects.map((project) => ({
    label: project.name,
    onSelect: wake(() => {
      wb.startNewSessionFor(project.id);
    }),
  }));

  const themeSubmenu: MenuItem[] = THEME_OPTIONS.map((opt) => ({
    label: tr(opt.label),
    checked: currentTheme === opt.id,
    onSelect: () => {
      wb.setTheme(opt.id);
    },
  }));

  const openDir = (kind: AppDirectoryKind) => () => {
    actions.closePopover();
    void wb.openAppDir(kind);
  };

  const directorySubmenu: MenuItem[] = [
    { label: tr("打开数据目录"), onSelect: openDir("data") },
    { label: tr("打开安装目录"), onSelect: openDir("install") },
    { label: tr("打开 pi 配置目录"), onSelect: openDir("piAgent") },
    { label: tr("打开旧版数据目录"), onSelect: openDir("legacyData") },
  ];

  return [
    { label: tr("版本 %{version}", { version: `v${version}` }), disabled: true },
    { type: "separator" },
    {
      label: visible ? tr("隐藏 PiDeck 窗口") : tr("显示 PiDeck 主窗口"),
      onSelect: () => {
        actions.closePopover();
        if (visible) actions.hideMainWindow();
        else actions.showMainWindow();
      },
    },
    { type: "separator" },
    {
      label: tr("新建对话"),
      onSelect: wake(() => {
        const selected = wb.selectedProject();
        if (selected && selected.id !== wb.chatProjectId()) {
          wb.startNewSessionFor(selected.id);
        } else {
          wb.startNewChat();
        }
      }),
    },
    {
      label: tr("打开命令面板"),
      onSelect: wake(() => {
        wb.paletteOpen.set(true);
      }),
    },
    projects.length > 0 && {
      label: tr("在项目中新建对话"),
      submenu: projectSubmenu,
    },
    recentSessions.length > 0 && {
      label: runningCount > 0 ? tr("活跃与最近会话（%{count} 运行中）", { count: runningCount }) : tr("最近会话"),
      submenu: sessionSubmenu,
    },
    { type: "separator" },
    {
      label: idleCount > 0 ? tr("释放空闲后台进程（%{count}）", { count: idleCount }) : tr("释放空闲后台进程"),
      disabled: idleCount === 0,
      onSelect: () => {
        void wb.releaseIdleAgents(false);
      },
    },
    {
      label: tr("外观主题（%{theme}）", { theme: tr(themeOption(currentTheme).label) }),
      submenu: themeSubmenu,
    },
    {
      label: tr("打开目录"),
      submenu: directorySubmenu,
    },
    { type: "separator" },
    {
      label: tr("偏好设置…"),
      onSelect: wake(() => wb.openSettings()),
    },
    {
      label: hasUpdate ? tr("查看可用更新…") : tr("检查更新…"),
      onSelect: wake(() => {
        wb.openSettings("update");
        if (!hasUpdate) void wb.checkUpdate();
      }),
    },
    { type: "separator" },
    {
      label: tr("退出 PiDeck"),
      onSelect: () => {
        actions.quitApp();
      },
    },
  ];
}

/** 根据实时工作台状态生成托盘 tooltip 与 macOS/Linux 状态栏标题。 */
export function buildTraySummary(wb: Workbench, os: string = platform.os): {
  tooltip: string;
  title?: TrayTitleRun[];
} {
  const running = wb.runningSessionCount();
  const total = wb.runtimes().length;
  const tooltip =
    running > 0
      ? tr("PiDeck · %{running} 个会话运行中（%{total} 个常驻进程）", { running, total })
      : total > 0
        ? tr("PiDeck · %{total} 个后台常驻进程", { total })
        : tr("PiDeck · 本地 AI 工作台");

  if (running > 0 && (os === "macos" || os === "linux")) {
    const p = wb.plugins.active().palette;
    return {
      tooltip,
      title: [{ text: ` ${running}`, color: p.statusRunning }],
    };
  }
  return { tooltip };
}

/**
 * 安装系统托盘图标、速控浮窗、右键菜单以及最小化到托盘生命周期。
 * 必须在主窗口组件渲染期间调用（依赖 `currentWindow()`）。
 */
export function installDesktopTray(wb: Workbench, deps: DesktopTrayDeps = {}): DesktopTrayController {
  const tray = deps.tray ?? Tray;
  const app = deps.app ?? Application;
  const winApi = deps.winApi ?? Window;
  const main = deps.mainWindow ?? currentWindow();
  const getDisplays = deps.getDisplays ?? displays;
  const os = deps.os ?? platform.os;
  const appId = appInfo().id;

  let popoverRef: WindowRef | null = null;
  let lastPopoverClosedAt = 0;

  const trayEnabled = () => wb.settings()?.settings.trayEnabled ?? true;
  const closeToTray = () => wb.settings()?.settings.closeToTray ?? true;
  const shouldHideOnClose = () => trayEnabled() && closeToTray();

  const isWindowVisible = () => {
    const state = main.state();
    return !!state && state.visible && !state.minimized;
  };

  function closePopover() {
    const current = popoverRef ?? winApi.get(TRAY_POPOVER_WINDOW_ID);
    popoverRef = null;
    if (current) {
      lastPopoverClosedAt = Date.now();
      try {
        current.close();
      } catch {
        // 浮窗已由失焦或系统关闭。
      }
    }
  }

  function showMainWindow() {
    const state = main.state();
    if (state?.minimized) main.restore();
    main.show();
    main.focus();
  }

  function hideMainWindow() {
    main.hide();
  }

  function toggleMainWindow() {
    if (isWindowVisible()) hideMainWindow();
    else showMainWindow();
  }

  function quitApp() {
    closePopover();
    try {
      tray.set(null);
    } catch {
      // 忽略清理期间的平台异常。
    }
    app.quit();
  }

  const actions: TrayActions = {
    isWindowVisible,
    showMainWindow,
    hideMainWindow,
    toggleMainWindow,
    closePopover,
    quitApp,
  };

  function openPopover(anchor: Bounds | null) {
    const sessions = selectTraySessions(wb);
    const projects = selectTrayProjects(wb);
    const size: Size = {
      width: TRAY_POPOVER_WIDTH,
      height: estimateTrayPopoverHeight(sessions.length, projects.length),
    };
    const origin = computeTrayPopoverOrigin(anchor, getDisplays(), size, os, main.state()?.display);
    try {
      const ref = winApi.open(
        () => <TrayPopover wb={wb} actions={actions} desktop />,
        {
          id: TRAY_POPOVER_WINDOW_ID,
          title: tr("PiDeck 托盘"),
          kind: "overlay",
          frame: "none",
          level: "floating",
          defaultSize: size,
          defaultPosition: origin ?? undefined,
          sizeToContent: "height",
          focusable: true,
          activate: true,
          taskbar: false,
          resizable: false,
          movable: false,
          closeOnBlur: true,
          closeOnEscape: true,
          transparent: true,
          shadow: true,
          pointerEvents: "auto",
        },
      );
      popoverRef = ref;
      ref.on("close", () => {
        if (popoverRef === ref) {
          popoverRef = null;
          lastPopoverClosedAt = Date.now();
        }
      });
    } catch {
      // 若当前平台或权限不允许打开浮窗，直接切换主窗口作为可靠回退。
      toggleMainWindow();
    }
  }

  function togglePopover(anchor: Bounds | null = null) {
    const existing = popoverRef ?? winApi.get(TRAY_POPOVER_WINDOW_ID);
    if (existing) {
      closePopover();
      return;
    }
    // 防止用户点击托盘图标时，因浮窗刚触发 closeOnBlur 关闭而在 200ms 内立即重开。
    if (Date.now() - lastPopoverClosedAt < 200) {
      return;
    }
    openPopover(anchor);
  }

  function buildOptions(): TrayOptions {
    const summary = buildTraySummary(wb, os);
    return {
      icon: selectTrayIcon(os),
      tooltip: summary.tooltip,
      title: summary.title,
      menu: buildTrayMenu(wb, actions),
      onClick: (event: TrayClickEvent) => {
        togglePopover(event.bounds);
      },
      onMenuOpen: () => {
        closePopover();
        if (trayEnabled()) {
          tray.set(buildOptions());
        }
      },
    };
  }

  // 响应式同步托盘状态、图标、菜单与退出模式。
  effect(() => {
    const enabled = trayEnabled();
    const mode = trayQuitMode(shouldHideOnClose(), os, appId);
    try {
      app.setQuitMode(mode);
    } catch {
      // 非桌面环境忽略。
    }
    if (!enabled) {
      closePopover();
      try {
        tray.set(null);
      } catch {
        // 忽略。
      }
      return;
    }
    // 订阅相关信号使 tooltip / title / 菜单保持最新。
    void main.state();
    void wb.theme();
    void wb.runtimes();
    void wb.runningSessionCount();
    void wb.globalSessions();
    void wb.projects();
    void wb.selectedProjectId();
    void wb.updater.status();
    try {
      tray.set(buildOptions());
    } catch {
      // 非桌面环境忽略。
    }
  });

  // 更新重启是新进程，不会收到 reopen / secondInstance。只在首次显示时补一次激活。
  if (os === "windows") {
    let checked = false;
    effect(() => {
      if (checked) return;
      const state = main.state();
      if (!state) return;
      checked = true;
      if (state.visible && !state.minimized && !state.focused) main.focus();
    });
  }

  // 从 Dock 重开或再次启动单实例时自动唤起隐藏在托盘的主窗口。
  try {
    cleanup(app.on("reopen", () => showMainWindow()));
  } catch {
    // 忽略。
  }
  try {
    cleanup(app.on("secondInstance", () => showMainWindow()));
  } catch {
    // 忽略。
  }

  cleanup(main.on("close", () => {
    closePopover();
    if (!shouldHideOnClose()) {
      try {
        tray.set(null);
      } catch {
        // 忽略。
      }
    }
  }));

  cleanup(() => {
    closePopover();
    try {
      tray.set(null);
    } catch {
      // 忽略。
    }
  });

  return {
    enabled: trayEnabled,
    shouldHideOnClose,
    isWindowVisible,
    showMainWindow,
    hideMainWindow,
    toggleMainWindow,
    togglePopover,
    closePopover,
    quitApp,
  };
}
