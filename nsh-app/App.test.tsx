import { expect, open, test } from "nsh/test";
import { applyLanguage } from "./ui/i18n";

// Existing snapshots intentionally exercise the Chinese interface, independent of OS locale.
applyLanguage("zh-CN");
import {
  basename,
  DARK,
  formatDuration,
  GAP,
  SPACE,
  LIGHT,
  paletteFor,
  relTime,
  tailPath,
} from "./ui/theme";

test("ink workbench palettes and typography helpers", () => {
  expect(paletteFor("light")).toBe(LIGHT);
  expect(paletteFor("dark")).toBe(DARK);
  expect(LIGHT.paper).toBe("#ffffff");
  expect(DARK.canvas).not.toBe(LIGHT.canvas);
  expect(LIGHT.hairline).toContain("rgba(13,13,13");
});

test("间距遵循 4 点网格，从组内到分区逐级增大", () => {
  for (const value of Object.values(SPACE)) {
    expect(value).toBeGreaterThan(0);
    expect(value % 4).toBe(0);
  }
  const levels = [GAP.tight, GAP.related, GAP.group, GAP.block, GAP.section, GAP.region];
  for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeGreaterThan(levels[i - 1]);
});

// Windows 分数缩放会让逻辑坐标带浮点尾差（如 12.0000076）。
function expectPoint(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThan(0.001);
}

test("项目总览的主入口随中栏宽度换行，展开后恢复等宽并排", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:继续最近会话");
  const actions = () => {
    const create = app.layout("label:新建会话");
    const resume = app.layout("label:继续最近会话");
    if (!create || !resume) throw new Error("缺少总览入口");
    const title = app.layout("id:overview-new-session-title");
    const quick = app.layout("label:侧栏新建会话");
    const schedule = app.layout("label:定时任务");
    if (!quick || !schedule) throw new Error("缺少侧栏操作入口");
    const brand = app.layout("label:回到项目总览");
    const search = app.layout("id:sidebar-search");
    const tab = app.layout("text:项目总览");
    if (!brand || !search || !tab) throw new Error("缺少品牌、搜索框或总览标签");
    expect(brand.x).toBe(search.x);
    expect(search.x).toBe(quick.x);
    expect(Math.abs(search.y + search.height / 2 - (tab.y + tab.height / 2))).toBeLessThanOrEqual(1);
    expect(quick.x).toBe(schedule.x);
    expect(quick.y + quick.height).toBe(schedule.y);
    const hint = app.layout("text:在当前项目使用 pi");
    const recent = app.layout("text:最近会话");
    if (!title || !hint || !recent) throw new Error("缺少入口文案或最近会话分区");
    expectPoint(hint.y - (title.y + title.height), GAP.tight);
    expectPoint(recent.y - (resume.y + resume.height), GAP.block);
    // 并排时 125% 缩放下 708 点对应 885 像素，均分后两侧会相差一个物理像素。
    if (create.y === resume.y) expect(Math.abs(create.width - resume.width)).toBeLessThan(1);
    else expectPoint(create.width, resume.width);
    return { create, resume };
  };
  const narrow = actions();
  expect(narrow.create.x).toBe(narrow.resume.x);
  expectPoint(narrow.resume.y - (narrow.create.y + narrow.create.height), GAP.group);
  await app.setViewport(1440, 900);
  const wide = actions();
  expect(wide.create.y).toBe(wide.resume.y);
  expectPoint(wide.resume.x - (wide.create.x + wide.create.width), GAP.group);
});

test("输入工具栏与底部上下文条在窄宽往返时保持控件分组，发送按钮、Git 分支与用量不被挤出", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:切换模型");
  await app.waitFor("id:composer-git-branch");
  let modelWidth: number | undefined;
  for (const [width, height] of [[1040, 640], [1440, 900], [1040, 640]]) {
    await app.setViewport(width, height);
    const card = app.layout("id:composer-card");
    const image = app.layout("label:添加图片");
    const model = app.layout("label:切换模型");
    const thinking = app.layout("label:切换思考强度");
    const send = app.layout("label:输入消息后可发送");
    const contextBar = app.layout("id:composer-context-bar");
    const gitBranch = app.layout("id:composer-git-branch");
    const usage = app.layout("id:composer-usage");
    if (!card || !image || !model || !thinking || !send || !contextBar || !gitBranch || !usage) {
      throw new Error("缺少输入工具栏或底部上下文条控件");
    }
    expect(!app.layout("id:composer-mode")).toBe(true);
    // 默认短模型名在窄窗口也要显示完整，不能靠截字给分组腾空间。
    modelWidth ??= model.width;
    expect(model.width).toBe(modelWidth);
    expect(model.x - image.x - image.width).toBe(GAP.group);
    // 原生缩放后坐标有浮点尾差（如 8.000015）。
    expect(Math.abs(thinking.x - model.x - model.width - GAP.related)).toBeLessThan(0.001);
    expect(send.x - thinking.x - thinking.width).toBeGreaterThanOrEqual(GAP.group);
    expect(send.x + send.width).toBeLessThanOrEqual(card.x + card.width - SPACE.sm);
    // 底部上下文条紧贴输入框下方，左放 Git 分支、右放用量，不超出输入卡左右边界。
    expect(contextBar.y).toBeGreaterThanOrEqual(card.y + card.height);
    expect(gitBranch.x).toBeGreaterThanOrEqual(card.x);
    expect(usage.x).toBeGreaterThan(gitBranch.x + gitBranch.width);
    expect(usage.x + usage.width).toBeLessThanOrEqual(card.x + card.width);
  }

  // 点击输入框旁的 Git 分支弹出切换列表，可直接切换分支。
  await app.press("id:composer-git-branch");
  await app.waitFor("label:快捷切换分支 main");
  await app.press("label:快捷切换分支 main");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已切换到分支 main")), { timeout: 4000 });

  // 打开会话并发送消息后，状态胶囊位于顶部标题栏（而非标签栏尾部）。
  await app.press("label:继续最近会话");
  await app.waitUntil(() => app.texts().some((text) => text.includes("测试全部通过")));
  await app.type("id:composer-input", "只回复 ok");
  await app.keyboard.press("enter");
  await app.waitFor("id:titlebar-session-status");
  await app.waitUntil(() => app.texts("id:titlebar-session-status").includes("已完成"), { timeout: 5000 });
  const statusPill = app.layout("id:titlebar-session-status");
  if (!statusPill) throw new Error("顶部标题栏缺少会话状态胶囊");
  expect(statusPill.y + statusPill.height).toBeLessThanOrEqual(42);
  expect(statusPill.x).toBeLessThan(600);
});

test("最小窗口新会话的开场建议完整显示在输入框上方", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:新建会话");
  await app.press("label:新建会话");
  await app.waitFor("label:找出最值得补测试的模块");
  const input = app.layout("text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）");
  if (!input) throw new Error("缺少新会话输入框");
  for (const label of ["梳理这个项目的结构", "查看当前改动并给出下一步", "找出最值得补测试的模块"]) {
    const suggestion = app.layout(`label:${label}`);
    if (!suggestion) throw new Error(`缺少开场建议 ${label}`);
    expect(input.y).toBeGreaterThan(suggestion.y + suggestion.height + 8);
  }
});

test("右侧抽屉默认选中上下文并排在首列，窄态下关闭按钮不遮挡末列标签，设置与主题按钮位于左下角", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 940, height: 640, platform: "windows" });
  await app.waitFor("label:关闭抽屉");
  await app.waitUntil(() => app.texts().includes("工作目录"));
  const contextTab = app.layout("text:上下文");
  const filesTab = app.layout("text:文件");
  const gitTab = app.layout("text:Git");
  const terminalTab = app.layout("text:终端");
  const closeBtn = app.layout("label:关闭抽屉");
  if (!contextTab || !filesTab || !gitTab || !terminalTab || !closeBtn) {
    throw new Error("缺少抽屉标签或关闭按钮");
  }
  const search = app.layout("id:sidebar-search");
  if (!search) throw new Error("缺少侧栏搜索框");
  for (const tab of [contextTab, filesTab, gitTab, terminalTab, closeBtn]) {
    expect(Math.abs(tab.y + tab.height / 2 - (search.y + search.height / 2))).toBeLessThanOrEqual(1);
  }
  expect(contextTab.x).toBeLessThan(filesTab.x);
  expect(filesTab.x).toBeLessThan(gitTab.x);
  expect(gitTab.x).toBeLessThan(terminalTab.x);
  expect(terminalTab.x + terminalTab.width).toBeLessThan(closeBtn.x);

  const themeBtn = app.layout("label:切换主题");
  const settingsBtn = app.layout("label:打开设置");
  if (!themeBtn || !settingsBtn) throw new Error("缺少左下角主题或设置按钮");
  expect(themeBtn.y).toBeGreaterThan(560);
  expect(settingsBtn.y).toBeGreaterThan(560);
  expect(themeBtn.x + themeBtn.width).toBeLessThanOrEqual(settingsBtn.x);
  expect(settingsBtn.x + settingsBtn.width).toBeLessThanOrEqual(260);
});

test("设置分类和内容共用标题基线，切换分类不改变导航列", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1120, height: 768, platform: "windows" });
  await app.press("label:打开设置");
  await app.waitFor("id:settings-rail-header");
  const rail = app.layout("id:settings-rail-header");
  const start = app.layout("label:设置分类 通用");
  if (!rail || !start) throw new Error("缺少设置导航");
  for (const name of ["通用", "MCP 与扩展", "关于"]) {
    const selector = "label:设置分类 " + name;
    await app.press(selector);
    await app.waitFor("id:settings-page-header >> text:" + name);
    const tab = app.layout(selector);
    const header = app.layout("id:settings-page-header");
    if (!tab || !header) throw new Error("缺少设置分类或标题：" + name);
    expectPoint(header.y, rail.y);
    expectPoint(header.height, rail.height);
    expectPoint(tab.x, start.x);
    expectPoint(tab.height, start.height);
  }
});

test("formats relative time, durations and path tails", () => {
  const now = 1_800_000_000_000;
  expect(relTime(now - 30_000, now)).toBe("刚刚");
  expect(relTime(now - 5 * 60_000, now)).toBe("5 分钟前");
  expect(relTime(now - 3 * 3600_000, now)).toBe("3 小时前");
  expect(relTime(now - 2 * 86400_000, now)).toBe("2 天前");
  expect(relTime(0, now)).toBe("—");
  applyLanguage("en");
  expect(relTime(now - 30_000, now)).toBe("just now");
  expect(relTime(now - 5 * 60_000, now)).toBe("5 min ago");
  applyLanguage("zh-CN");
  expect(formatDuration(0)).toBe("");
  expect(formatDuration(42)).toBe("42ms");
  expect(formatDuration(1500)).toBe("1.5s");
  expect(formatDuration(65_000)).toBe("1m5s");
  expect(basename("C:\\Users\\me\\Projects\\demo\\App.tsx")).toBe("App.tsx");
  expect(tailPath("C:\\Users\\me\\Projects\\demo", 2)).toBe("…/Projects/demo");
  expect(tailPath("", 2)).toBe("");
});

test("万条历史：抵达上边界按页加载，向下滚动可回到最新", async () => {
  const app = await open("./testing/TimelinePreview.tsx", { width: 760, height: 640, platform: "windows" });
  await app.press("label:history-10k");
  await app.waitFor("text:历史答复 9999");
  const viewport = () => app.layout("id:timeline-scroll")!;
  const column = () => app.layout("id:timeline-column")!;
  for (const start of [9904, 9856]) {
    await app.scroll("id:timeline-scroll", column().y - viewport().y - 80);
    await app.waitFor(`text:history-10k:${start}`);
    await app.wait(120);
    const anchor = app.layout(`text:历史问题 ${start + 48}`)!;
    expect(Math.abs(anchor.y - viewport().y) < 160).toBe(true);
  }
  for (let i = 0; i < 2; i++) {
    await app.scroll("id:timeline-scroll", column().y + column().height - viewport().y - viewport().height + 120);
    await app.wait(120);
  }
  await app.waitFor("text:历史答复 9999");
  expect(app.layout("text:历史答复 9999")!.clipped).toBe(false);
  expect(app.texts()).toContain("history-10k:9856");
}, 90000);

test("工具全文：按需跨页查看，直接复制不会漏掉 4000 字后的原文", async () => {
  const app = await open("./testing/TimelinePreview.tsx", { width: 660, height: 820, platform: "windows" });
  await app.press("label:long-output");
  await app.press("运行命令");
  await app.waitFor("label:查看全文");
  await app.press("label:复制全文");
  const text = "诊断 😀".repeat(1000) + "后半段".repeat(800) + "结尾校验";
  await app.waitUntil(() => app.clipboard() === text);
  expect(app.texts().includes("1 / 2")).toBe(false);
  await app.press("label:查看全文");
  await app.waitFor("label:下一页");
  await app.press("label:下一页");
  await app.waitUntil(() => app.texts().some(t => t.endsWith("结尾校验")));
  await app.press("label:收起全文");
  await app.waitFor("label:查看全文");
  expect(app.texts().some(t => t.endsWith("结尾校验"))).toBe(false);
});

test("读取图片：首次展开早于图片落盘，自动补上小图并可放大", async () => {
  const app = await open("./testing/TimelinePreview.tsx", { width: 660, height: 640, platform: "windows" });
  await app.press("label:read-delayed");
  await app.press("label:读取文件 .nsh/aux-night-term-review.png");
  const thumb = "label:查看图片 1";
  await app.waitFor(thumb);
  const rect = app.layout(thumb)!;
  expect(rect.width <= 72 && rect.height <= 56).toBe(true);
  expect(app.texts()).toContain("Read image file .nsh/aux-night-term-review.png [image/png]");
  await app.press(thumb);
  await app.waitFor("label:关闭图片预览");
  await app.press("label:关闭图片预览");
});

test("读取图片：流式结果到达后显示缩略图，可放大，缺图保留原文", async () => {
  const app = await open("./testing/TimelinePreview.tsx", { width: 660, height: 820, platform: "windows" });
  const read = "label:读取文件 C:/Temp/preview.png";
  const note = "Read image file C:/Temp/preview.png [image/png]";
  await app.press("label:read-start");
  await app.press(read);
  expect(app.shows("label:查看图片 1")).toBe(false);
  await app.press("label:read-done");
  await app.waitFor("label:查看图片 1");
  expect(app.texts()).toContain(note);
  await app.press("label:查看图片 1");
  await app.waitFor("label:关闭图片预览");
  await app.press("label:关闭图片预览");
  await app.press("label:复制工具结果");
  await app.waitUntil(() => app.clipboard() === note + "\n[图片]");
  await app.press(read);
  expect(app.shows("label:查看图片 1")).toBe(false);
  await app.press(read);
  await app.waitFor("label:查看图片 1");
  await app.press("label:read-missing");
  await app.press(read);
  await app.waitUntil(() => app.texts().includes(note + "\n[图片]"));
  expect(app.shows("label:查看图片 1")).toBe(false);
});

test("流式工具切换正式消息 ID 后保持展开，可查看和复制预览以外的结果", async () => {
  const app = await open("./testing/TimelinePreview.tsx", { width: 660, height: 820, platform: "windows" });
  await app.press("运行命令");
  await app.waitUntil(() => app.texts().includes("检查中"));
  await app.press("label:finish");
  await app.waitUntil(() => app.texts().includes("失败"));
  expect(app.texts()).toContain("结果");
  expect(app.texts()).toContain("123ms");
  expect(app.texts()).not.toContain("运行中");
  await app.setViewport(420, 600);
  const args = app.layout("text:参数")!;
  const result = app.layout("text:结果")!;
  const expand = app.layout("label:展开工具结果")!;
  const copy = app.layout("label:复制工具结果")!;
  expectPoint(args.x, result.x);
  expect(expand.clipped).toBe(false);
  expect(copy.clipped).toBe(false);
  expect(copy.x - expand.x - expand.width).toBeGreaterThanOrEqual(GAP.tight);
  await app.setViewport(660, 820);
  const hasLastLine = () => app.texts().some((text) => text.includes("诊断 15"));
  expect(hasLastLine()).toBe(false);
  await app.press("label:复制工具结果");
  await app.waitUntil(() => !!app.clipboard()?.includes("诊断 15"));
  expect(app.clipboard()).toBe(Array.from({ length: 15 }, (_, i) => `诊断 ${i + 1}`).join("\n"));
  await app.press("label:展开工具结果");
  await app.waitUntil(hasLastLine);
  await app.press("label:收起工具结果");
  await app.waitUntil(() => !hasLastLine());
});

test("shell renders workspace scopes, content search, groups and streams a reply", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));
  expect(app.texts()).toContain("项目总览");
  expect(app.texts()).toContain("最近会话");
  expect(app.texts()).toContain("客户端");

  // 快捷键：Ctrl+P 打开项目切换，Esc 关闭；Ctrl+N 新建会话
  await app.keyboard.press("mod+p");
  await app.waitUntil(() => app.texts().includes("切换项目"));
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("切换项目"));
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));

  // 新会话里选模型：模型列表已由 pi 引擎就绪
  await app.press("id:composer-card >> label:切换模型");
  await app.waitUntil(() => app.texts().includes("GPT-5.4"), { timeout: 3000 });
  await app.press("GPT-5.4");
  await app.waitFor("label:关闭通知");
  await app.press("label:关闭通知");
  expect(app.texts()).toContain("GPT-5.4");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));

  // 右侧抽屉默认选中「上下文」，切换到「文件」读取 fixture 文件树并预览 README.md
  await app.waitUntil(() => app.texts().includes("工作目录"));
  await app.press("文件");
  await app.waitUntil(() => app.texts().includes("README.md"));
  await app.press("README.md");
  await app.waitUntil(() => app.texts().some((text) => text.includes("PiDeck NSH 重构夹具项目")));
  await app.press("label:复制文件路径");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已复制文件路径")), { timeout: 3000 });
  expect(app.clipboard()).toBe("C:\\work\\alpha\\README.md");
  await app.press("label:关闭通知");
  await app.press("返回文件树");
  await app.waitUntil(() => app.texts().includes("src"));

  // 从「活动」最近历史打开 pi 会话，阅读历史，展开合并后的过程组与工具调用
  await app.press("label:活动");
  await app.waitUntil(() => app.shows("label:会话 重构 PiDeck"), { timeout: 3000 });
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已读取")));
  expect(app.texts()).toContain("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。");
  const reply = app.layout("text:测试全部通过，第一版界面已可上手。");
  const copy = app.layout("label:复制回复 4");
  const quickReply = app.layout("label:快捷回复：看预览");
  if (!reply || !copy || !quickReply) throw new Error("缺少第二轮回复或操作栏");
  // 正文、复制操作栏、快捷回复分三行，相邻两行均使用同一间距。
  expectPoint(copy.y - reply.y - reply.height, GAP.related);
  expectPoint(quickReply.y - copy.y - copy.height, GAP.related);
  await app.press("label:执行过程 已思考 · 读取文件 1 · 运行命令 1");
  await app.waitUntil(() => app.shows("读取文件"));
  await app.press("读取文件");
  await app.waitUntil(() => app.texts().includes("参数"));
  expect(app.texts()).toContain("结果");

  // 在 Composer 输入并发送，夹具按 pi RPC 事件流回放
  await app.type("text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）", "只回复 ok");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已收到：只回复 ok。")), { timeout: 5000 });
  expect(app.texts()).toContain("工具读取完成");

  // 内容索引搜索：Beta 规划标题不含“发布清单”，靠会话内容命中并显示片段
  const searchBefore = app.layout("id:sidebar-search");
  await app.type("text:搜索全部会话（标题或内容）", "发布清单");
  await app.waitUntil(() => app.texts().includes("内容"), { timeout: 3000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("Beta 发布清单")), { timeout: 3000 });
  const searchAfter = app.layout("id:sidebar-search");
  if (!searchBefore || !searchAfter) throw new Error("缺少侧栏搜索框");
  expect(Math.abs(searchAfter.y - searchBefore.y)).toBeLessThanOrEqual(1);
  await app.press("label:会话 Beta 规划");
  await app.waitUntil(() => app.texts().some((text) => text.includes("发布清单已整理")));
  await app.press("label:加载更早消息");
  await app.waitUntil(() => app.texts().some((text) => text.includes("当前分支 nsh，有 2 项未提交改动")));
  expect(app.texts()).not.toContain("加载更早消息");

  // 活动：当前会话运行中 + 跨项目最近历史
  await app.press("label:活动");
  await app.waitUntil(() => app.texts().includes("运行中"));
  await app.waitUntil(() => app.texts().includes("已连接 · 等待输入"), { timeout: 3000 });
  expect(app.texts()).toContain("最近历史");
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));

  // 聊天：固定聊天与复用的 PiDeck Chat 项目
  await app.press("label:聊天");
  await app.waitUntil(() => app.texts().includes("已固定"));
  await app.waitUntil(() => app.texts().includes("每日聊天"));
  await app.press("label:固定会话 每日聊天");
  await app.waitUntil(() => app.shows("label:取消固定会话 每日聊天"), { timeout: 3000 });
  await app.press("label:新建聊天");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));

  // 项目：分组折叠、添加本地目录、新建分组并纳入目录
  await app.press("label:项目");
  await app.waitUntil(() => app.texts().includes("客户端"));
  await app.press("label:折叠分组 客户端");
  await app.waitUntil(() => app.shows("label:展开分组 客户端"));
  await app.press("label:展开分组 客户端");
  await app.waitUntil(() => app.shows("label:折叠分组 客户端"));

  await app.press("label:添加目录");
  await app.waitUntil(() => app.texts().includes("添加本地目录"));
  await app.type("text:输入或粘贴目录路径，例如 D:\\work\\project", "C:\\work\\gamma");
  await app.press("label:添加项目");
  await app.waitUntil(() => app.shows("label:项目 gamma"), { timeout: 3000 });

  await app.press("label:新建分组");
  await app.waitUntil(() => app.texts().includes("新建项目分组"));
  await app.type("text:例如：工作项目、客户端、后端服务", "新分组");
  await app.press("label:勾选项目 gamma");
  await app.press("label:创建分组");
  await app.waitUntil(() => app.shows("label:编辑分组 新分组"), { timeout: 3000 });

  // 项目展开内联显示所有会话，直接打开旧版 ACP 归档并显示只读提示
  if (!app.shows("label:会话 Beta 会话")) {
    await app.press("label:项目 Beta");
  }
  await app.waitUntil(() => app.shows("label:会话 Beta 会话"), { timeout: 3000 });
  await app.press("label:会话 Beta 会话");
  await app.waitUntil(() => app.texts().some((text) => text.includes("旧版 PiDeck 的 ACP 后端保存")));
  expect(app.texts()).toContain("只读会话 · 旧版 ACP 归档缺失，续聊请在当前项目新建会话");
});

test("侧边栏会话默认按页加载，项目、已归档、活动与聊天列表均支持点击加载更多", async () => {
  const app = await open("./testing/SessionPaginationPreview.tsx", {
    width: 420,
    height: 760,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.shows("label:会话 项目会话 1"), { timeout: 4000 });
  expect(app.shows("label:会话 项目会话 10")).toBe(true);
  expect(app.shows("label:会话 项目会话 11")).toBe(false);
  expect(app.shows("label:加载更多会话 Alpha")).toBe(true);
  expect(app.texts()).toContain("加载更多（还有 14 条）");

  await app.press("label:加载更多会话 Alpha");
  await app.waitUntil(() => app.shows("label:会话 项目会话 24"), { timeout: 4000 });
  expect(app.shows("label:加载更多会话 Alpha")).toBe(false);

  await app.press("label:已归档会话");
  await app.waitUntil(() => app.shows("label:会话 归档会话 1"), { timeout: 4000 });
  expect(app.shows("label:会话 归档会话 15")).toBe(true);
  expect(app.shows("label:会话 归档会话 16")).toBe(false);
  expect(app.shows("label:加载更多已归档会话")).toBe(true);
  await app.press("label:加载更多已归档会话");
  await app.waitUntil(() => app.shows("label:会话 归档会话 18"), { timeout: 4000 });
  expect(app.shows("label:加载更多已归档会话")).toBe(false);

  await app.press("label:活动");
  await app.waitUntil(() => app.shows("label:加载更多最近历史"), { timeout: 4000 });
  expect(app.texts()).toContain("加载更多（还有 29 条）");
  await app.press("label:加载更多最近历史");
  await app.waitUntil(() => app.texts().includes("加载更多（还有 9 条）"), { timeout: 4000 });
  await app.press("label:加载更多最近历史");
  await app.waitUntil(() => !app.shows("label:加载更多最近历史"), { timeout: 4000 });

  await app.press("label:聊天");
  await app.waitUntil(() => app.shows("label:会话 聊天会话 1"), { timeout: 4000 });
  expect(app.shows("label:会话 聊天会话 15")).toBe(true);
  expect(app.shows("label:会话 聊天会话 16")).toBe(false);
  expect(app.shows("label:加载更多聊天会话")).toBe(true);
  await app.press("label:加载更多聊天会话");
  await app.waitUntil(() => app.shows("label:会话 聊天会话 20"), { timeout: 4000 });
  expect(app.shows("label:加载更多聊天会话")).toBe(false);
});

test("默认窗口下会话消息列与底部输入框光学居中对齐", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1440,
    height: 900,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitFor("label:继续最近会话");
  await app.press("label:继续最近会话");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已读取")));

  const checkAligned = () => {
    const timelineCol = app.layout("id:timeline-column");
    const composerCard = app.layout("id:composer-card");
    if (!timelineCol || !composerCard) throw new Error("缺少时间线列或输入卡片");
    expect(Math.abs(timelineCol.x - composerCard.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(timelineCol.width - composerCard.width)).toBeLessThanOrEqual(1);
  };

  // 右抽屉开启（中栏宽约 864）时与输入框左右边界一致
  checkAligned();
  // 关闭右抽屉后（中栏宽约 1184）仍保持左右边界一致
  await app.press("label:关闭抽屉");
  await app.wait(60);
  checkAligned();
});