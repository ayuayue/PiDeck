import { expect, open, test } from "nsh/test";
import {
  basename,
  DARK,
  formatDuration,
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

test("formats relative time, durations and path tails", () => {
  const now = 1_800_000_000_000;
  expect(relTime(now - 30_000, now)).toBe("刚刚");
  expect(relTime(now - 5 * 60_000, now)).toBe("5 分钟前");
  expect(relTime(now - 3 * 3600_000, now)).toBe("3 小时前");
  expect(relTime(now - 2 * 86400_000, now)).toBe("2 天前");
  expect(relTime(0, now)).toBe("—");
  expect(formatDuration(0)).toBe("");
  expect(formatDuration(42)).toBe("42ms");
  expect(formatDuration(1500)).toBe("1.5s");
  expect(formatDuration(65_000)).toBe("1m5s");
  expect(basename("C:\\Users\\me\\Projects\\demo\\App.tsx")).toBe("App.tsx");
  expect(tailPath("C:\\Users\\me\\Projects\\demo", 2)).toBe("…/Projects/demo");
  expect(tailPath("", 2)).toBe("");
});

test("shell renders fixture projects, history, tools and streams a reply", async () => {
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

  // 快捷键：Ctrl+P 打开项目切换，Esc 关闭；Ctrl+N 新建会话
  await app.keyboard.press("mod+p");
  await app.waitUntil(() => app.texts().includes("切换项目"));
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("切换项目"));
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));

  // 新会话里选模型：模型列表已由 pi 引擎就绪
  await app.press("label:切换模型");
  await app.waitUntil(() => app.texts().includes("GPT-5.4"), { timeout: 3000 });
  await app.press("GPT-5.4");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));

  // 文件抽屉默认打开，读取 fixture 文件树并预览 README.md
  await app.waitUntil(() => app.texts().includes("README.md"));
  await app.press("README.md");
  await app.waitUntil(() => app.texts().some((text) => text.includes("PiDeck NSH 重构夹具项目")));
  await app.press("返回文件树");
  await app.waitUntil(() => app.texts().includes("src"));

  // 打开 pi 会话，阅读历史，展开工具调用
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已读取")));
  expect(app.texts()).toContain("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。");
  await app.press("读取文件");
  await app.waitUntil(() => app.texts().includes("参数"));
  expect(app.texts()).toContain("结果");

  // 在 Composer 输入并发送，夹具按 pi RPC 事件流回放
  await app.type("text:给 pi 发指令…（Enter 发送，Shift+Enter 换行）", "只回复 ok");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已收到：只回复 ok。")), { timeout: 5000 });
  expect(app.texts()).toContain("工具读取完成");

  // 跨项目全局搜索：直接搜索 Beta 的会话，打开后加载更早消息
  await app.type("text:搜索全部会话", "Beta 规划");
  await app.waitUntil(() => app.texts().includes("Beta 规划"), { timeout: 3000 });
  await app.press("label:会话 Beta 规划");
  await app.waitUntil(() => app.texts().some((text) => text.includes("发布清单已整理")));
  await app.press("label:加载更早消息");
  await app.waitUntil(() => app.texts().some((text) => text.includes("当前分支 nsh，有 2 项未提交改动")));
  expect(app.texts()).not.toContain("加载更早消息");

  // 项目切换器：通过项目面板在 Alpha / Beta 间切换
  await app.press("label:项目 Beta");
  await app.waitUntil(() => app.texts().some((text) => text.includes("切换项目")));
  await app.press("项目：Alpha");
  await app.waitUntil(() => app.texts().includes("项目总览"));
  await app.waitUntil(() => app.texts().includes("最近会话"));

  await app.press("label:项目 Alpha");
  await app.press("项目：Beta");
  await app.waitUntil(() => app.texts().includes("Beta 会话"));
  await app.press("label:会话 Beta 会话");
  await app.waitUntil(() => app.texts().some((text) => text.includes("旧版 PiDeck 的 ACP 后端保存")));
  expect(app.texts()).toContain("只读会话 · 旧版 ACP 归档缺失，续聊请在当前项目新建会话");
});