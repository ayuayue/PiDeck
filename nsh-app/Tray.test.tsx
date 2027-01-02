import { expect, open, test } from "nsh/test";
import { applyLanguage } from "./ui/i18n";

applyLanguage("zh-CN");
import type { Display } from "nsh/desktop";
import type { ChatRuntime, Project, Session } from "./ui/api";
import {
  buildTrayMenu,
  buildTraySummary,
  computeTrayPopoverOrigin,
  selectTrayIcon,
  trayQuitMode,
  TRAY_POPOVER_WINDOW_ID,
} from "./ui/desktopTray";
import { GAP, SPACE } from "./ui/spacing";
import {
  estimateTrayPopoverHeight,
  selectTrayProjects,
  selectTraySessions,
  TRAY_POPOVER_WIDTH,
  TRAY_SPACING,
  type TrayActions,
} from "./ui/TrayPopover";
import { createWorkbench } from "./ui/workbench";

const PRIMARY_DISPLAY: Display = {
  id: "1",
  name: "Primary",
  primary: true,
  bounds: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
  visibleBounds: { origin: { x: 0, y: 0 }, size: { width: 1920, height: 1040 } },
  scaleFactor: 1,
  cutouts: [],
};

const MAC_DISPLAY: Display = {
  id: "2",
  name: "Mac",
  primary: true,
  bounds: { origin: { x: 0, y: 0 }, size: { width: 1440, height: 900 } },
  visibleBounds: { origin: { x: 0, y: 28 }, size: { width: 1440, height: 872 } },
  scaleFactor: 2,
  cutouts: [],
};

const SECONDARY_DISPLAY: Display = {
  id: "3",
  name: "Right",
  primary: false,
  bounds: { origin: { x: 1920, y: 0 }, size: { width: 1280, height: 1024 } },
  visibleBounds: { origin: { x: 1920, y: 0 }, size: { width: 1280, height: 984 } },
  scaleFactor: 1,
  cutouts: [],
};

test("托盘间距令牌遵循 4 点网格，且严格满足格式塔组内小于组间", () => {
  for (const value of Object.values(TRAY_SPACING)) {
    expect(value % 4).toBe(0);
  }
  expect(TRAY_SPACING.atom).toBe(GAP.tight);
  expect(TRAY_SPACING.cluster).toBe(GAP.related);
  expect(TRAY_SPACING.section).toBe(GAP.block);
  expect(TRAY_SPACING.atom < TRAY_SPACING.cluster).toBe(true);
  expect(TRAY_SPACING.cluster < TRAY_SPACING.section).toBe(true);
  expect(TRAY_SPACING.atom < TRAY_SPACING.cardPadding).toBe(true);
  expect(TRAY_SPACING.cardPadding < TRAY_SPACING.shellPadX).toBe(true);
  expect(TRAY_SPACING.rowPadY < TRAY_SPACING.rowPadX).toBe(true);
  expect(TRAY_SPACING.rowPadX < TRAY_SPACING.shellPadX).toBe(true);
  expect(estimateTrayPopoverHeight(3, 4) % 4).toBe(0);
});

test("Windows 开发基座允许系统关窗后退出，正式版和其他平台保留托盘驻留", () => {
  const local = "com.ayuayue.pideck-nsh.local";
  expect(trayQuitMode(true, "windows", local)).toBe("platform");
  expect(trayQuitMode(true, "windows", "com.ayuayue.pi-desktop")).toBe("explicit");
  expect(trayQuitMode(true, "macos", local)).toBe("explicit");
  expect(trayQuitMode(false, "windows", null)).toBe("platform");
});

test("Windows 托盘图标使用彩色 PNG（避免 SVG 被当模板染黑），macOS 使用单色模板 SVG", () => {
  expect(selectTrayIcon("windows").url.endsWith("pideck-app-icon.png")).toBe(true);
  expect(selectTrayIcon("linux").url.endsWith("pideck-app-icon.png")).toBe(true);
  expect(selectTrayIcon("macos").url.endsWith("pideck-tray-template.svg")).toBe(true);
});

test("托盘浮窗定位贴靠图标边缘、适配多屏并严守可见安全区", () => {
  const size = { width: TRAY_POPOVER_WIDTH, height: 480 };

  // Windows 底部任务栏右侧托盘：浮窗位于图标正上方且不超出右边界。
  const winOrigin = computeTrayPopoverOrigin(
    { origin: { x: 1840, y: 1048 }, size: { width: 24, height: 24 } },
    [PRIMARY_DISPLAY],
    size,
    "windows",
  )!;
  expect(winOrigin.x).toBe(1920 - size.width - SPACE.sm);
  expect(winOrigin.y).toBe(1040 - size.height - SPACE.sm);

  // macOS 顶部菜单栏托盘：浮窗紧贴菜单栏下方。
  const macOrigin = computeTrayPopoverOrigin(
    { origin: { x: 1200, y: 4 }, size: { width: 24, height: 22 } },
    [MAC_DISPLAY],
    size,
    "macos",
  )!;
  expect(macOrigin.y).toBe(MAC_DISPLAY.visibleBounds.origin.y + SPACE.sm);
  expect(macOrigin.x).toBe(Math.round(1212 - size.width / 2));

  // 左侧任务栏：浮窗放在图标右侧。
  const leftOrigin = computeTrayPopoverOrigin(
    { origin: { x: 8, y: 500 }, size: { width: 24, height: 24 } },
    [PRIMARY_DISPLAY],
    size,
    "linux",
  )!;
  expect(leftOrigin.x).toBe(8 + 24 + SPACE.sm);

  // Linux 无锚点回退：放右下角；macOS 无锚点回退：放右上角。
  const linuxFallback = computeTrayPopoverOrigin(null, [PRIMARY_DISPLAY], size, "linux")!;
  expect(linuxFallback).toEqual({
    x: 1920 - size.width - SPACE.sm,
    y: 1040 - size.height - SPACE.sm,
  });
  const macFallback = computeTrayPopoverOrigin(null, [MAC_DISPLAY], size, "macos")!;
  expect(macFallback).toEqual({
    x: 1440 - size.width - SPACE.sm,
    y: MAC_DISPLAY.visibleBounds.origin.y + SPACE.sm,
  });

  // 多显示器：锚点落在副屏时应定位到副屏可见区域内。
  const secondOrigin = computeTrayPopoverOrigin(
    { origin: { x: 3120, y: 992 }, size: { width: 24, height: 24 } },
    [PRIMARY_DISPLAY, SECONDARY_DISPLAY],
    size,
    "windows",
  )!;
  expect(secondOrigin.x).toBe(1920 + 1280 - size.width - SPACE.sm);
  expect(secondOrigin.y).toBe(984 - size.height - SPACE.sm);
});

test("托盘会话与项目排序、状态摘要及右键原生菜单契约正确", () => {
  const wb = createWorkbench();
  wb.info.set({
    name: "PiDeck",
    mode: "test",
    version: "1.2.3",
    dataDir: "/data",
    projectsFile: "/projects.json",
    catalogFile: "/catalog.json",
  });
  const projects: Project[] = [
    { id: "chat", name: "聊天", kind: "chat", path: "/chat", environment: "native", pinned: false, sortOrder: 0, lastOpenedAt: 9999, exists: true, sessionCount: 1, activeSessionCount: 0 },
    { id: "p1", name: "Alpha", kind: "git", path: "/a", environment: "native", pinned: false, sortOrder: 1, lastOpenedAt: 200, exists: true, sessionCount: 2, activeSessionCount: 1 },
    { id: "p2", name: "Pinned", kind: "git", path: "/b", environment: "native", pinned: true, sortOrder: 2, lastOpenedAt: 100, exists: true, sessionCount: 1, activeSessionCount: 0 },
  ];
  const sessions: Session[] = [
    { id: "s-old", projectId: "p1", title: "运行中任务", source: "pi", status: "active", updatedAt: 100, model: "m", provider: "p", filePath: "/s1", backend: "pi", archivePath: "" },
    { id: "s-new", projectId: "p2", title: "最新空闲会话", source: "pi", status: "idle", updatedAt: 500, model: "m", provider: "p", filePath: "/s2", backend: "pi", archivePath: "" },
    { id: "s-sub", projectId: "p1", title: "子代理", source: "pi", status: "idle", updatedAt: 900, model: "m", provider: "p", filePath: "/s3", backend: "pi", archivePath: "", isSubagent: true },
    { id: "s-arch", projectId: "p1", title: "已归档", source: "pi", status: "archived", updatedAt: 950, model: "m", provider: "p", filePath: "/s4", backend: "pi", archivePath: "" },
  ];
  const runtimes: ChatRuntime[] = [
    { runtimeId: 1, backend: "pi", projectId: "p1", sessionId: "s-old", status: "streaming", streaming: true },
    { runtimeId: 2, backend: "pi", projectId: "p2", sessionId: "s-new", status: "ready", streaming: false },
  ];
  wb.projects.set(projects);
  wb.chatProjectId.set("chat");
  wb.selectedProjectId.set("p1");
  wb.globalSessions.set(sessions);
  wb.runtimes.set(runtimes);

  // 运行中会话置顶，过滤子代理与归档会话。
  const pickedSessions = selectTraySessions(wb);
  expect(pickedSessions.map((s) => s.id)).toEqual(["s-old", "s-new"]);
  expect(pickedSessions[0].running).toBe(true);
  expect(pickedSessions[1].running).toBe(false);

  // 快捷项目过滤 chat 占位，置顶优先。
  const pickedProjects = selectTrayProjects(wb);
  expect(pickedProjects.map((p) => p.id)).toEqual(["p2", "p1"]);

  // Tooltip 与平台标题区分。
  const winSummary = buildTraySummary(wb, "windows");
  expect(winSummary.tooltip).toContain("1 个会话运行中");
  expect(winSummary.title).toBeUndefined();
  const macSummary = buildTraySummary(wb, "macos");
  expect(macSummary.title?.[0]?.text).toBe(" 1");

  // 原生右键菜单可执行回调。
  const calls: string[] = [];
  const actions: TrayActions = {
    isWindowVisible: () => true,
    showMainWindow: () => calls.push("show"),
    hideMainWindow: () => calls.push("hide"),
    toggleMainWindow: () => calls.push("toggle"),
    closePopover: () => calls.push("close-pop"),
    quitApp: () => calls.push("quit"),
  };
  const menu = buildTrayMenu(wb, actions).filter((item): item is NonNullable<Exclude<typeof item, false>> => Boolean(item));
  expect(menu[0] && "label" in menu[0] ? menu[0].label : "").toBe("版本 v1.2.3");
  expect(menu[0] && "disabled" in menu[0] ? menu[0].disabled : false).toBe(true);
  const toggleItem = menu.find((item) => "label" in item && item.label === "隐藏 PiDeck 窗口");
  expect(toggleItem && "onSelect" in toggleItem).toBe(true);
  if (toggleItem && "onSelect" in toggleItem) toggleItem.onSelect?.();
  expect(calls).toEqual(["close-pop", "hide"]);

  const quitItem = menu.find((item) => "label" in item && item.label === "退出 PiDeck");
  expect(quitItem && "onSelect" in quitItem).toBe(true);
  if (quitItem && "onSelect" in quitItem) quitItem.onSelect?.();
  expect(calls).toEqual(["close-pop", "hide", "quit"]);

  // 「打开目录」子菜单覆盖数据目录、安装目录、pi 配置目录与旧版数据目录。
  const openedDirs: string[] = [];
  wb.openAppDir = async (kind) => {
    openedDirs.push(kind);
    return true;
  };
  const dirMenu = menu.find((item) => "label" in item && item.label === "打开目录");
  expect(dirMenu && "submenu" in dirMenu && Array.isArray(dirMenu.submenu)).toBe(true);
  if (dirMenu && "submenu" in dirMenu && dirMenu.submenu) {
    const labels = dirMenu.submenu.map((sub) => (sub && "label" in sub ? sub.label : ""));
    expect(labels).toEqual(["打开数据目录", "打开安装目录", "打开 pi 配置目录", "打开旧版数据目录"]);
    for (const sub of dirMenu.submenu) {
      if (sub && "onSelect" in sub) sub.onSelect?.();
    }
  }
  expect(openedDirs).toEqual(["data", "install", "piAgent", "legacyData"]);

  // 托盘「检查更新」直接进入软件更新分类，而不是关于页。
  wb.checkUpdate = async () => { calls.push("check-update"); };
  const updateItem = menu.find((item) => "label" in item && item.label === "检查更新…");
  expect(updateItem && "onSelect" in updateItem).toBe(true);
  if (updateItem && "onSelect" in updateItem) updateItem.onSelect?.();
  expect(wb.settingsOpen()).toBe(true);
  expect(wb.settingsCategory()).toBe("update");
  expect(calls).toContain("check-update");
});

test("托盘速控浮窗布局严格满足 4pt 格式塔组内小于组间，且零裁切", async () => {
  const app = await open("./testing/TrayPreview.tsx", { width: 760, height: 740, platform: "windows" });
  await app.waitFor("label:模拟切换托盘内联预览");
  await app.press("label:模拟切换托盘内联预览");
  await app.waitFor("id:tray-popover");

  const popover = app.layout("id:tray-popover")!;
  const body = app.layout("id:tray-body")!;
  const quickActions = app.layout("id:tray-quick-actions")!;
  const newChat = app.layout("id:tray-action-new-chat")!;
  const palette = app.layout("id:tray-action-palette")!;
  const releaseIdle = app.layout("id:tray-action-release-idle")!;
  const sessionsSection = app.layout("id:tray-sessions-section")!;
  const sessionRun = app.layout("id:tray-session-s-run")!;
  const sessionRecent = app.layout("id:tray-session-s-recent")!;
  const projectsSection = app.layout("id:tray-projects-section")!;
  const dirsSection = app.layout("id:tray-dirs-section")!;
  const dirData = app.layout("id:tray-dir-data")!;
  const dirInstall = app.layout("id:tray-dir-install")!;
  const dirPi = app.layout("id:tray-dir-pi")!;
  const footer = app.layout("id:tray-footer")!;

  expect(popover.width).toBe(TRAY_POPOVER_WIDTH);
  expect(popover.clipped).toBe(false);
  expect(newChat.clipped).toBe(false);
  expect(palette.clipped).toBe(false);
  expect(sessionRun.clipped).toBe(false);
  expect(dirData.clipped).toBe(false);
  expect(dirInstall.clipped).toBe(false);
  expect(dirPi.clipped).toBe(false);
  expect(footer.clipped).toBe(false);

  // 同组横向/纵向间距 = GAP.related (8)
  const tileHorizontalGap = palette.x - (newChat.x + newChat.width);
  const tileVerticalGap = releaseIdle.y - (newChat.y + newChat.height);
  const dirGap1 = dirInstall.x - (dirData.x + dirData.width);
  const dirGap2 = dirPi.x - (dirInstall.x + dirInstall.width);
  expect(tileHorizontalGap).toBe(GAP.related);
  expect(tileVerticalGap).toBe(GAP.related);
  expect(dirGap1).toBe(GAP.related);
  expect(dirGap2).toBe(GAP.related);

  // 列表行间距 = GAP.tight (4) < 同组间距 (8) < 区块间距 = GAP.block (16)
  const sessionRowGap = sessionRecent.y - (sessionRun.y + sessionRun.height);
  const quickToSessionsGap = sessionsSection.y - (quickActions.y + quickActions.height);
  const sessionsToProjectsGap = projectsSection.y - (sessionsSection.y + sessionsSection.height);
  const projectsToDirsGap = dirsSection.y - (projectsSection.y + projectsSection.height);
  expect(sessionRowGap).toBe(GAP.tight);
  expect(quickToSessionsGap).toBe(GAP.block);
  expect(sessionsToProjectsGap).toBe(GAP.block);
  expect(projectsToDirsGap).toBe(GAP.block);
  expect(sessionRowGap < tileVerticalGap).toBe(true);
  expect(tileVerticalGap < quickToSessionsGap).toBe(true);

  // 面板左右内边距对称（SPACE.lg = 16，含 1pt 外框）
  expect(quickActions.x - body.x).toBe(SPACE.lg);
  expect(body.x + body.width - (palette.x + palette.width)).toBe(SPACE.lg);
  expect(dirData.x - body.x).toBe(SPACE.lg);
  expect(body.x + body.width - (dirPi.x + dirPi.width)).toBe(SPACE.lg);
});

test("Windows 更新重启后主窗首次显示未激活时补焦，随后不抢托盘浮窗焦点", async () => {
  const app = await open("./testing/TrayPreview.tsx", { width: 760, height: 740, platform: "windows" });
  await app.waitFor("text:tray:on");
  const main = app.window("main");
  await app.waitUntil(() => main.state()?.focused === true, { timeout: 1500 });
  await app.press("label:模拟左键点击托盘");
  const popover = app.window(TRAY_POPOVER_WINDOW_ID);
  await app.waitUntil(() => popover.state()?.focused === true, { timeout: 1500 });
  expect(main.state()?.focused).toBe(false);
});

test("托盘交互闭环：左键弹浮窗、快捷操作、关闭隐藏到托盘与重唤起、彻底退出", async () => {
  const app = await open("./testing/TrayPreview.tsx", { width: 760, height: 740, platform: "windows" });
  await app.waitFor("text:tray:on");
  expect(app.shows("text:quitMode:explicit")).toBe(true);

  // 1. 左键点击托盘打开独立浮窗，点击「释放空闲」回收空闲运行时。
  await app.press("label:模拟左键点击托盘");
  const popWin = app.window(TRAY_POPOVER_WINDOW_ID);
  await app.waitUntil(() => !!popWin.state()?.visible, { timeout: 2500 });
  expect(app.shows("text:v0.1.0")).toBe(true);
  await app.press("id:tray-action-release-idle");
  await app.waitFor("text:release-idle");

  // 2. 点击「切换主题」实时切换主工作台与托盘主题（亮白色 ↔ 暗色），快捷卡片配色同步更新。
  const beforeBg = app.viewStyle("id:tray-action-palette")?.backgroundColor;
  await app.press("id:tray-action-theme");
  await app.waitFor("text:theme:dark");
  const afterBg = app.viewStyle("id:tray-action-palette")?.backgroundColor;
  expect(afterBg).not.toBe(beforeBg);

  // 3. 点击运行中会话的停止按钮，停止该会话但不关闭浮窗。
  await app.press("id:tray-stop-s-run");
  await app.waitFor("text:stop-session:s-run");
  expect(popWin.state()?.visible).toBe(true);

  // 4. 点击「命令面板」关闭浮窗并唤起主窗命令面板。
  await app.press("id:tray-action-palette");
  await app.waitFor("text:palette:open");
  await app.waitUntil(() => popWin.state() === null, { timeout: 1500 });

  // 5. 关闭主窗口按钮在 closeToTray=true 时隐藏窗口到托盘，不销毁主窗口。
  const main = app.window("main");
  await main.pressClose();
  await app.waitUntil(() => main.state()?.visible === false, { timeout: 1500 });
  expect(app.windowIds()).toContain("main");

  // 6. 收到系统 reopen 事件后恢复主窗口可见并聚焦。
  await app.reopen();
  await app.waitUntil(() => main.state()?.visible === true, { timeout: 1500 });

  // 7. 再次打开托盘浮窗，测试打开最近会话与快捷项目新建对话。
  await app.wait(220);
  await app.press("label:模拟左键点击托盘");
  await app.waitUntil(() => !!popWin.state()?.visible, { timeout: 2500 });
  await app.press("label:打开会话 排查 Windows 托盘图标 DPI 缩放模糊问题");
  await app.waitFor("text:open-session:s-recent");
  await app.waitUntil(() => popWin.state() === null, { timeout: 1500 });

  await app.wait(220);
  await app.press("label:模拟左键点击托盘");
  await app.waitUntil(() => !!popWin.state()?.visible, { timeout: 2500 });
  await app.press("id:tray-project-kernel");
  await app.waitFor("text:new-session:kernel");
  await app.waitUntil(() => popWin.state() === null, { timeout: 1500 });

  // 7.5 快捷打开本地目录：数据目录、安装目录、pi 配置目录（点击后自动收起浮窗）。
  for (const [id, kind] of [
    ["tray-dir-data", "data"],
    ["tray-dir-install", "install"],
    ["tray-dir-pi", "piAgent"],
  ] as const) {
    await app.wait(220);
    await app.press("label:模拟左键点击托盘");
    await app.waitUntil(() => !!popWin.state()?.visible, { timeout: 2500 });
    await app.press(`id:${id}`);
    await app.waitFor(`text:open-dir:${kind}`);
    await app.waitUntil(() => popWin.state() === null, { timeout: 1500 });
  }

  // 8. 再次打开托盘浮窗并点击「退出」，关闭浮窗并触发 app.quit。
  await app.wait(220);
  await app.press("label:模拟左键点击托盘");
  await app.waitUntil(() => !!popWin.state()?.visible, { timeout: 2500 });
  await app.press("id:tray-action-quit");
  await app.waitFor("text:quit:1");
  await app.waitUntil(() => popWin.state() === null, { timeout: 1500 });

  // 9. 关闭托盘总开关后清除托盘并恢复 quitMode=platform。
  await app.press("label:模拟关闭托盘开关");
  await app.waitFor("text:tray:off");
  await app.waitFor("text:quitMode:platform");
});

test("关闭最小化到托盘后，主窗口关闭按钮直接关闭窗口", async () => {
  const app = await open("./testing/TrayPreview.tsx", { width: 760, height: 680, platform: "windows" });
  await app.waitFor("text:quitMode:explicit");
  await app.press("label:模拟关闭最小化到托盘");
  await app.waitFor("text:quitMode:platform");
  await app.window("main").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("main"), { timeout: 1500 });
});

test("设置页通用分类展示系统托盘配置并可持久化切换", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1200, height: 760, platform: "windows" });
  await app.waitFor("label:新建会话");
  await app.keyboard.press("mod+,");
  await app.waitFor("label:默认使用 pi 后端");
  await app.scroll("label:默认使用 pi 后端", 5000);
  await app.waitFor("label:启用系统托盘图标");
  await app.waitFor("label:关闭主窗口时最小化到托盘");

  // 关闭「启用系统托盘图标」后，依赖项「关闭主窗口时最小化到托盘」应自动收起。
  await app.press("label:启用系统托盘图标");
  await app.waitFor("text:已关闭系统托盘图标");
  expect(app.shows("label:关闭主窗口时最小化到托盘")).toBe(false);

  // 重新开启后恢复显示。
  await app.press("label:启用系统托盘图标");
  await app.waitFor("text:已开启系统托盘图标");
  await app.waitFor("label:关闭主窗口时最小化到托盘");
});
