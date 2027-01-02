import { expect, open, test } from "nsh/test";
import {
  buildSessionTabEntries,
  closeOtherSessionTabs,
  closeSessionTabs,
  cycleSessionTab,
  flattenSessionTabEntries,
  openSessionTab,
  pickFallbackTabAfterClose,
  reorderSessionTabsByDisplayOrder,
  togglePinSessionTab,
} from "./ui/sessionTabs";

test("预览标签可从插件页启用、跨项目复用、右键保留并批量关闭未启动标签", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:打开设置");
  await app.press("label:打开设置");
  await app.press("label:设置分类 插件系统");
  await app.press("label:插件详情：外观");
  await app.waitFor("id:plugin-settings-scroll");
  for (let i = 0; i < 20 && !app.shows("label:标签打开方式：固定"); i++) {
    await app.scroll("id:plugin-settings-scroll", 300);
  }
  await app.waitFor("label:标签打开方式：固定");
  expect(app.accessibility("label:标签打开方式：固定")?.selected).toBe(true);
  await app.press("label:标签打开方式：预览");
  expect(app.accessibility("label:标签打开方式：预览")?.selected).toBe(true);
  await app.press("label:关闭设置");
  await app.press("label:活动");
  await app.press("label:会话 重构 PiDeck");
  await app.waitFor("label:标签 重构 PiDeck");
  await app.rightClick("label:标签 重构 PiDeck");
  await app.waitFor("保留标签");
  await app.keyboard.press("escape");
  await app.press("label:会话 Beta 规划");
  await app.waitFor("label:标签 Beta 规划");
  expect(app.shows("label:标签 重构 PiDeck")).toBe(false);
  await app.rightClick("label:标签 Beta 规划");
  await app.waitFor("保留标签");
  await app.press("保留标签");
  await app.press("label:会话 重构 PiDeck");
  await app.waitFor("label:标签 重构 PiDeck");
  expect(app.shows("label:标签 Beta 规划")).toBe(true);
  await app.rightClick("label:标签 Beta 规划");
  await app.press("固定标签");
  await app.rightClick("label:标签 重构 PiDeck");
  expect(app.shows("关闭非运行中标签")).toBe(true);
  await app.press("关闭未启动标签");
  await app.waitUntil(() => !app.shows("label:标签 重构 PiDeck"));
  expect(app.shows("label:标签 Beta 规划")).toBe(true);
});

test("首轮回复后列表尚未收录，侧栏、快捷键和跨项目新建都能开始独立对话", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.shows("label:新建会话"));
  await app.press("label:新建会话");
  const input = "text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）";
  for (const action of ["sidebar", "quick", "shortcut", "project"]) {
    await app.waitUntil(() => app.texts().includes("开始一个新会话"));
    await app.type(input, action);
    await app.keyboard.press("enter");
    await app.waitUntil(() => app.texts().includes(`已收到：${action}。`));
    if (action === "shortcut") await app.keyboard.press("mod+n");
    else if (action === "quick") await app.press("label:侧栏新建会话");
    else await app.press(action === "sidebar" ? "label:在 Alpha 新建会话" : "label:在 Beta 新建会话");
    await app.waitUntil(() => app.texts().includes("开始一个新会话"));
    expect(app.texts()).not.toContain(`已收到：${action}。`);
  }
  expect(app.texts()).toContain("Beta / 新会话");
});

test("sessionTabs pure helpers maintain pin, project grouping, cycling, fallback and drag reorder", () => {
  const projectMap: Record<string, string | undefined> = {
    a1: "alpha",
    a2: "alpha",
    b1: "beta",
    b2: "beta",
    u1: undefined,
  };
  const projectOf = (id: string) => projectMap[id];

  // 打开去重 + 固定前置 + 同项目聚拢
  let tabs: string[] = [];
  let pinned: string[] = [];
  tabs = openSessionTab(tabs, pinned, "a1");
  tabs = openSessionTab(tabs, pinned, "b1");
  tabs = openSessionTab(tabs, pinned, "a2");
  tabs = openSessionTab(tabs, pinned, "b2");
  tabs = openSessionTab(tabs, pinned, "a1"); // 重复打开不改顺序
  expect(tabs).toEqual(["a1", "b1", "a2", "b2"]);

  const entries = buildSessionTabEntries(tabs, pinned, projectOf);
  expect(entries).toEqual([
    { kind: "project", projectId: "alpha", sessionIds: ["a1", "a2"] },
    { kind: "project", projectId: "beta", sessionIds: ["b1", "b2"] },
  ]);
  expect(flattenSessionTabEntries(entries)).toEqual(["a1", "a2", "b1", "b2"]);

  // 固定 b2 后，b2 平铺在最前，普通区继续按项目聚拢
  ({ tabs, pinned } = togglePinSessionTab(tabs, pinned, "b2"));
  expect(pinned).toEqual(["b2"]);
  const pinnedOrder = flattenSessionTabEntries(buildSessionTabEntries(tabs, pinned, projectOf));
  expect(pinnedOrder).toEqual(["b2", "a1", "a2", "b1"]);

  // Ctrl+Tab / Ctrl+Shift+Tab 按显示顺序环绕切换
  expect(cycleSessionTab(pinnedOrder, "b2", 1)).toBe("a1");
  expect(cycleSessionTab(pinnedOrder, "b2", -1)).toBe("b1");
  expect(cycleSessionTab(pinnedOrder, "b1", 1)).toBe("b2");
  expect(cycleSessionTab(["a1"], "a1", 1)).toBeNull();

  // 关闭当前标签的相邻回退：优先同位右侧，末尾回退左侧
  expect(pickFallbackTabAfterClose(pinnedOrder, ["a1"], "a1")).toBe("a2");
  expect(pickFallbackTabAfterClose(pinnedOrder, ["b1"], "b1")).toBe("a2");
  expect(pickFallbackTabAfterClose(["a1"], ["a1"], "a1")).toBeNull();

  // 跨项目拖拽：整组挪到目标组之后
  const reordered = reorderSessionTabsByDisplayOrder(
    ["a1", "a2", "b1", "b2"],
    [],
    projectOf,
    "a1",
    "b1",
    "after",
  );
  expect(reordered).not.toBeNull();
  expect(
    flattenSessionTabEntries(buildSessionTabEntries(reordered!.tabs, reordered!.pinned, projectOf)),
  ).toEqual(["b1", "b2", "a1", "a2"]);

  // 同项目内拖拽：交换组内位置
  const intra = reorderSessionTabsByDisplayOrder(
    ["a1", "a2", "b1"],
    [],
    projectOf,
    "a2",
    "a1",
    "before",
  );
  expect(intra?.tabs).toEqual(["a2", "a1", "b1"]);

  // 普通 Tab 拖到固定区：自动固定
  const pinByDrag = reorderSessionTabsByDisplayOrder(
    ["b2", "a1", "a2"],
    ["b2"],
    projectOf,
    "a1",
    "b2",
    "before",
  );
  expect(pinByDrag?.pinned).toEqual(["a1", "b2"]);
  expect(pinByDrag?.tabs).toEqual(["a1", "b2", "a2"]);

  // 关闭单个 & 关闭其他
  const closed = closeSessionTabs(["b2", "a1", "a2"], ["b2"], ["b2"]);
  expect(closed).toEqual({ tabs: ["a1", "a2"], pinned: [] });
  const onlyOne = closeOtherSessionTabs(["b2", "a1", "a2"], ["b2"], "a1");
  expect(onlyOne).toEqual({ tabs: ["a1"], pinned: [] });
});

test("窄中栏启动提示、长目录和审批选项不外溢，连接错误只显示一次", async () => {
  const app = await open("./testing/ChatStatesPreview.tsx", { width: 420, height: 600, platform: "windows" });
  await app.waitFor("id:new-session-directory");
  const column = app.layout("id:composer-column");
  if (!column) throw new Error("未找到输入区");
  const inColumn = (selector: string) => {
    const box = app.layout(selector);
    if (!box) throw new Error(`未找到 ${selector}`);
    expect(box.x).toBeGreaterThanOrEqual(column.x);
    expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width);
    return box;
  };
  inColumn("text:pi 将在以下目录工作：");
  inColumn("id:new-session-directory");
  expect(app.texts().filter(text => text.includes("会话运行时…")).length).toBe(1);
  await app.press("label:连接失败");
  await app.waitUntil(() => app.texts().some(text => text.includes("ECONNREFUSED")));
  expect(app.texts().filter(text => text.includes("ECONNREFUSED")).length).toBe(1);
  await app.press("label:权限请求");
  await app.waitFor("label:允许本次");
  const once = inColumn("label:允许本次");
  const custom = inColumn("label:仅允许本次在当前项目目录内修改应用程序配置文件及本地工具运行参数，不允许修改用户级配置、其他工作区或当前目录之外的任何文件");
  const reject = inColumn("label:拒绝");
  expect(custom.height).toBeGreaterThan(once.height);
  expect(reject.y).toBeGreaterThanOrEqual(custom.y + custom.height);
  expect(reject.y + reject.height).toBeLessThanOrEqual(inColumn("id:composer-card").y);
});

test("三栏会话内搜索在最小窗口和宽屏均保留输入、导航及关闭按钮", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:打开会话 重构 PiDeck");
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitFor("label:在会话中查找");
  await app.keyboard.press("mod+f");
  await app.waitFor("label:会话内搜索");
  const checkLayout = () => {
    const pane = app.layout("id:session-tab-content");
    const field = app.layout("label:会话内搜索");
    if (!pane || !field) throw new Error("未找到会话中栏或搜索框");
    expect(field.width).toBeGreaterThan(100);
    let right = field.x + field.width;
    for (const name of ["上一个搜索匹配", "下一个搜索匹配", "关闭会话内搜索"]) {
      const button = app.layout(`label:${name}`);
      if (!button) throw new Error(`未找到搜索按钮：${name}`);
      expect(button.x).toBeGreaterThanOrEqual(right);
      expect(Math.abs(button.y + button.height / 2 - field.y - field.height / 2)).toBeLessThan(2);
      right = button.x + button.width;
    }
    expect(right).toBeLessThanOrEqual(pane.x + pane.width);
  };
  checkLayout();
  await app.type("label:会话内搜索", "继续");
  await app.waitFor("text:1 / 2");
  checkLayout();
  await app.press("label:下一个搜索匹配");
  await app.waitFor("text:2 / 2");
  await app.setViewport(1440, 900);
  checkLayout();
  await app.setViewport(1040, 640);
  await app.press("label:清空搜索关键词");
  await app.type("label:会话内搜索", "无结果的关键词");
  await app.waitFor("text:无匹配");
  checkLayout();
  await app.press("label:关闭会话内搜索");
  await app.waitUntil(() => !app.shows("label:会话内搜索"));
});

test("会话标题栏收起管理操作，重启运行中的 Agent 须确认，只读会话不提供重启", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitUntil(() => app.shows("label:打开会话 重构 PiDeck"));
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:更多会话操作"));
  expect(app.shows("label:在会话中查找")).toBe(true);
  for (const label of ["重命名会话", "复制会话", "导出会话 HTML", "归档会话", "删除会话"]) {
    expect(app.shows(`label:${label}`)).toBe(false);
  }

  await app.type("text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）", "需要审批");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("label:允许本次"), { timeout: 4000 });
  const requestRestart = async () => {
    await app.press("label:更多会话操作");
    await app.press("重启 Agent");
    await app.waitUntil(() => app.shows("label:停止并重启"));
  };
  await requestRestart();
  await app.press("label:取消重启");
  expect(app.shows("label:允许本次")).toBe(true);
  await requestRestart();
  await app.press("label:停止并重启");
  await app.waitUntil(() => app.texts().includes("已重启 Agent"), { timeout: 4000 });
  expect(app.shows("label:允许本次")).toBe(false);
  expect(app.texts()).toContain("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。");

  await app.press("label:关闭通知");
  await app.press("label:会话 修复登录");
  await app.waitUntil(() => app.texts().includes("只读"));
  if (app.shows("label:关闭通知")) await app.press("label:关闭通知");
  await app.waitUntil(() => !app.shows("text:已重启 Agent"));
  await app.press("label:更多会话操作");
  expect(app.texts()).toContain("重命名会话");
  expect(app.texts()).not.toContain("重启 Agent");
}, 45000);

test("multi-tab session bar switches, cycles, pins, opens new tab and closes tabs", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));

  // 从「活动」打开两个跨项目会话，两个标签页同时驻留在多 Tab 栏
  await app.press("label:活动");
  await app.waitUntil(() => app.shows("label:会话 重构 PiDeck"), { timeout: 4000 });
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:标签 重构 PiDeck"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。"), { timeout: 4000 });

  await app.press("label:会话 Beta 规划");
  await app.waitUntil(() => app.shows("label:标签 Beta 规划"), { timeout: 4000 });
  expect(app.shows("label:标签 重构 PiDeck")).toBe(true);
  expect(app.shows("label:标签 Beta 规划")).toBe(true);

  // 点击前一个标签快速切回，原会话内容立即呈现且两个标签都保留
  await app.press("label:标签 重构 PiDeck");
  await app.waitUntil(() => app.texts().includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。"), { timeout: 4000 });
  expect(app.shows("label:标签 Beta 规划")).toBe(true);

  // Ctrl+Tab 切换到下一个标签，Ctrl+Shift+Tab 切回
  await app.keyboard.press("ctrl+tab");
  await app.waitUntil(() => !app.texts().includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。"), { timeout: 4000 });
  await app.keyboard.press("ctrl+shift+tab");
  await app.waitUntil(() => app.texts().includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。"), { timeout: 4000 });

  // 右键固定标签：关闭按钮隐藏，Ctrl+W 提示不可直接关闭；取消固定后恢复
  await app.rightClick("label:标签 重构 PiDeck");
  await app.waitUntil(() => app.texts().includes("固定标签"), { timeout: 4000 });
  await app.press("固定标签");
  await app.waitUntil(() => !app.shows("label:关闭标签 重构 PiDeck"), { timeout: 4000 });

  await app.keyboard.press("mod+w");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已固定的标签页请先取消固定后再关闭")), { timeout: 4000 });
  expect(app.shows("label:标签 重构 PiDeck")).toBe(true);

  await app.rightClick("label:标签 重构 PiDeck");
  await app.waitUntil(() => app.texts().includes("取消固定标签"), { timeout: 4000 });
  await app.press("取消固定标签");
  await app.waitUntil(() => app.shows("label:关闭标签 重构 PiDeck"), { timeout: 4000 });

  // 点击「+」新建标签页 → 选项目进入新会话标签 → 关闭新会话标签回到前一个会话
  await app.press("label:新建标签页");
  await app.waitUntil(() => app.texts().includes("在「Alpha」新建会话"), { timeout: 4000 });
  await app.press("在「Alpha」新建会话");
  await app.waitUntil(() => app.shows("label:关闭新会话标签"), { timeout: 4000 });
  expect(app.texts()).toContain("开始一个新会话");

  await app.press("label:关闭新会话标签");
  await app.waitUntil(() => !app.shows("label:关闭新会话标签"), { timeout: 4000 });

  // 关闭一个标签回退到另一个，关闭全部标签回到项目总览
  await app.press("label:关闭标签 重构 PiDeck");
  await app.waitUntil(() => !app.shows("label:标签 重构 PiDeck"), { timeout: 4000 });
  expect(app.shows("label:标签 Beta 规划")).toBe(true);

  await app.press("label:关闭标签 Beta 规划");
  await app.waitUntil(() => !app.shows("label:标签 Beta 规划"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("项目总览"), { timeout: 4000 });
});

test("未发送的项目草稿切走仍有标签，切回保留输入，关闭后不再出现", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.shows("label:会话 重构 PiDeck"));
  await app.press("label:新建会话");
  await app.type("text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）", "待发送草稿");
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:标签 重构 PiDeck"));
  expect(app.shows("label:关闭新会话标签")).toBe(true);
  await app.keyboard.press("ctrl+tab");
  await app.waitUntil(() => app.texts().includes("Alpha / 新会话"));
  expect(app.shows("text:待发送草稿")).toBe(true);
  await app.press("label:关闭新会话标签");
  await app.waitUntil(() => app.texts().includes("Alpha / 重构 PiDeck"));
  expect(app.shows("label:关闭新会话标签")).toBe(false);
});

test("聊天首轮尚未收录时切回每日聊天，首条消息仍显示在标签和聊天列表", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.shows("label:聊天"));
  await app.press("label:聊天");
  await app.press("label:新建聊天");
  await app.waitUntil(() => app.texts().includes("Chat / 新会话"));
  await app.type("text:在 Chat 里给 pi 发指令…（/ 命令 · @ 引用文件）", "安排周末行程");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("已收到：安排周末行程。"));
  await app.press("label:会话 每日聊天");
  await app.waitUntil(() => app.shows("label:标签 每日聊天"));
  expect(app.shows("label:标签 安排周末行程")).toBe(true);
  expect(app.shows("label:会话 安排周末行程")).toBe(true);
  await app.press("label:标签 安排周末行程");
  await app.waitUntil(() => app.texts().includes("Chat / 安排周末行程"));
  expect(app.texts()).toContain("已收到：安排周末行程。");
});

test("新建会话发送消息后顶部标签栏无需切换即同步真实标题与自动改名", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.shows("label:新建会话"));
  await app.press("label:新建会话");
  await app.waitUntil(() => app.shows("label:关闭新会话标签"), { timeout: 4000 });
  expect(app.texts()).toContain("新会话");

  const input = "text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）";
  await app.type(input, "检查落盘标题同步");
  await app.keyboard.press("enter");

  // 无需切换会话：顶部 Tab 立即由「新会话」转为真实会话标签并展示新标题
  await app.waitUntil(() => app.shows("label:标签 检查落盘标题同步"), { timeout: 4000 });
  expect(app.shows("label:关闭新会话标签")).toBe(false);
  expect(app.texts()).not.toContain("新会话");

  // 收到 session_renamed 自动总结标题事件后，当前 Tab 与侧栏同步刷新标题
  const activeInput = "text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）";
  await app.waitUntil(() => app.shows(activeInput), { timeout: 4000 });
  await app.type(activeInput, "继续处理并触发自动改名");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("label:标签 自动总结后的标题"), { timeout: 4000 });
  expect(app.shows("label:会话 自动总结后的标题")).toBe(true);
});
