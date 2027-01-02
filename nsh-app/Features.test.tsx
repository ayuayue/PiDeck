import { expect, open, test, type App } from "nsh/test";
import { applyLanguage } from "./ui/i18n";
import { orderedAcpTools } from "./ui/acpToolOrder";
import { shareMessages, shareText, wrapShareLine } from "./ui/messageShare";
import { buildTimelineEntries } from "./ui/timelineModel";

// 多次操作可叠放通知；断言反馈后再关闭，避免挡住右上角的下一次点击。
async function dismissNotifications(app: App) {
  while (app.shows("label:关闭通知")) {
    await app.press("label:关闭通知 >> nth=0");
  }
}

test("多条分享保留对话顺序和正文，附件仅标数量，图片换行不截断 Unicode 码点", () => {
  const entries = buildTimelineEntries([
    { id: "u", kind: "user", imageCount: 2 },
    { id: "a", kind: "assistant", blocks: [
      { type: "thinking", text: "内部推理" },
      { type: "tool", id: "t", name: "read", result: "本机内容", done: true },
      { type: "text", text: "**结论**" },
    ] },
    { id: "n", kind: "notice", text: "系统通知" },
  ]);
  const keys = new Set(entries.map(entry => entry.renderKey).reverse());
  applyLanguage("zh-CN");
  const selected = shareMessages(entries, keys);
  expect(shareText(selected, true)).toBe("## 我\n\n[图片 ×2]\n\n## 助手\n\n**结论**");
  applyLanguage("en");
  expect(shareText(shareMessages(entries, keys), true)).toBe("## Me\n\n[Images ×2]\n\n## Assistant\n\n**结论**");
  applyLanguage("system");
  expect(wrapShareLine("甲🚀乙", part => part.length <= 2)).toEqual(["甲", "🚀", "乙"]);
  expect(wrapShareLine("", () => true)).toEqual([""]);
});

test("消息分享支持单选、逆序多选、取消和切换会话，纯文本不包含 Markdown 标记或工具输出", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.waitFor("label:会话 重构 PiDeck");
  await app.press("label:会话 重构 PiDeck");
  await app.waitFor("label:分享消息 2");
  await app.press("label:分享消息 2");
  await app.waitFor("label:多选分享");
  expect(app.shows("label:加入分享 1")).toBe(false);
  expect(app.shows("已选 1 条")).toBe(false);
  expect(app.shows("label:生成分享图片")).toBe(true);
  await app.press("label:复制Markdown");
  await app.waitFor("label:分享消息 2");
  expect(app.clipboard()).toContain("已读取 `ui/AppShell.tsx`");
  expect(app.clipboard()).not.toContain("## 助手");
  await app.press("label:分享消息 2");
  await app.press("label:多选分享");
  await app.waitFor("label:取消选择 2");
  await app.press("label:加入分享 1");
  expect(app.shows("已选 2 条")).toBe(true);
  await app.press("label:复制纯文本");
  await app.waitFor("label:分享消息 2");
  expect(app.clipboard()).toContain("我：\n继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。\n\n助手：\n已读取 ui/AppShell.tsx");
  expect(app.clipboard()).not.toContain("nsh check");
  expect(app.clipboard()).not.toContain("`");
  await app.press("label:分享消息 1");
  await app.press("label:多选分享");
  await app.press("label:加入分享 2");
  await app.press("label:取消选择 1");
  expect(app.shows("已选 1 条")).toBe(true);
  await app.press("label:取消选择 2");
  expect(app.shows("已选 0 条")).toBe(true);
  await app.keyboard.press("escape");
  expect(app.shows("label:取消分享")).toBe(false);
  await app.press("label:分享消息 2");
  await app.press("label:多选分享");
  await app.press("label:会话 修复登录");
  await app.waitUntil(() => !app.shows("label:生成分享图片"));
});

test("自动发现的 ACP 工具首次保存后仍在原位，不改变手动工具或默认回退顺序", () => {
  const presets = [{ id: "claude-agent" }, { id: "gemini" }];
  const claude = { id: "local-acp-claude-agent" };
  const gemini = { id: "local-acp-gemini" };
  const manual = [{ id: "custom-2" }, { id: "custom-1" }];
  const before = [...manual, claude, gemini];
  const refreshed = [...manual, gemini, claude];
  expect(orderedAcpTools(refreshed, presets)).toEqual(before);
  expect(refreshed[2]).toBe(gemini);
});

async function openClaudeToolSettings() {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows", colorScheme: "light" });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.press("设置分类 ACP 工具");
  await app.waitUntil(() => app.texts().includes("预设库 · 2"));
  await app.press("ACP 预设库");
  await app.waitUntil(() => app.texts().includes("Claude Agent"));
  await app.press("label:添加 >> nth=0");
  await app.waitUntil(() => app.texts().includes("已添加 · 1"), { timeout: 4000 });
  expect(app.texts()).toContain("已添加 Claude Agent");
  await app.press("已添加的 ACP 工具");
  await app.waitUntil(() => app.texts().includes("Claude Agent"));
  return app;
}

test("ACP 大模型目录默认收起，可搜索选择并恢复工具默认", async () => {
  const app = await openClaudeToolSettings();
  await app.press("label:刷新模型");
  await app.waitUntil(() => app.shows("模型目录已刷新"));
  expect(app.texts()).toContain("跟随工具默认");
  expect(app.texts()).not.toContain("Claude Opus 4.6");
  const picker = "label:选择 Claude Agent 的默认模型";
  await app.press(picker);
  await app.type("label:搜索默认模型", "REMOTE-SONNET-100");
  await app.waitUntil(() => app.shows("label:设默认模型 remote-sonnet-100"));
  await app.press("label:设默认模型 remote-sonnet-100");
  await app.waitUntil(() => app.shows("默认模型已更新"));
  expect(app.shows("label:搜索默认模型")).toBe(false);
  expect(app.texts()).toContain("Claude Sonnet 4.6 · remote-magpie › workspace-100");
  await app.press(picker);
  await app.type("label:搜索默认模型", "no-such-model");
  await app.waitUntil(() => app.shows("没有匹配的模型"));
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("label:搜索默认模型"));
  await app.press(picker);
  await app.press("label:跟随工具默认");
  await app.waitUntil(() => app.shows("已设为跟随工具默认"));
  expect(app.texts()).toContain("跟随工具默认");
});

test("ACP 审批列表切换后即时回显，编辑和重新进入不回退", async () => {
  const app = await openClaudeToolSettings();
  await app.waitUntil(() => app.shows("id:acp-permission-bypass-selected"));
  expect(app.texts()).toContain("默认工具");
  await app.press("label:权限 默认");
  await app.waitUntil(() => app.shows("id:acp-permission-ask-selected"));
  expect(app.texts()).toContain("Claude Agent 的审批策略已改为「默认」");
  expect(app.texts()).toContain("已保存");
  await app.press("label:权限 接受编辑");
  await app.waitUntil(() => app.shows("id:acp-permission-accept-edits-selected"));
  await app.press("label:权限 自动");
  await app.waitUntil(() => app.shows("id:acp-permission-auto-selected"));
  await app.press("label:权限 只读");
  await app.waitUntil(() => app.shows("id:acp-permission-read-only-selected"));
  expect(app.texts()).toContain("Claude Agent 的审批策略已改为「只读」");
  await app.press("label:编辑");
  await app.press("label:权限 跳过审批");
  await app.waitUntil(() => app.shows("id:acp-permission-bypass-selected"));
  await app.press("label:保存");
  await app.waitUntil(() => app.texts().includes("已保存工具配置"));
  await app.press("ACP 预设库");
  await app.press("label:添加");
  await app.waitUntil(() => app.texts().includes("已添加 · 2"));
  await app.press("已添加的 ACP 工具");
  await app.press("label:权限 默认 >> nth=1");
  await app.waitUntil(() => app.texts().includes("Gemini CLI 的审批策略已改为「默认」"));
  expect(app.shows("id:acp-permission-ask-selected")).toBe(true);
  expect(app.shows("id:acp-permission-bypass-selected")).toBe(true);
  await app.press("ACP 预设库");
  await app.press("已添加的 ACP 工具");
  await app.waitUntil(() => app.shows("id:acp-permission-bypass-selected"));
});

test("settings, imports, permissions and git flows work end to end", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));

  // 会话操作：重命名 → 归档 → 在已归档区恢复 → 删除（墓碑）
  await app.press("label:打开会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:更多会话操作"), { timeout: 4000 });
  await app.press("label:更多会话操作");
  await app.press("重命名会话");
  await app.waitUntil(() => app.shows("label:保存标题"), { timeout: 4000 });
  await app.type("text:输入新的会话标题", "NSH 外壳改版");
  await app.press("label:保存标题");
  await app.waitUntil(() => !app.shows("label:保存标题"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("NSH 外壳改版"), { timeout: 4000 });
  await dismissNotifications(app);

  await app.press("label:更多会话操作");
  await app.press("归档会话");
  await app.waitUntil(() => !app.shows("label:更多会话操作"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:已归档会话"), { timeout: 4000 });
  await app.press("label:已归档会话");
  await app.waitUntil(() => app.shows("label:恢复已归档会话 NSH 外壳改版"), { timeout: 4000 });
  await app.press("label:恢复已归档会话 NSH 外壳改版");
  await app.waitUntil(() => !app.shows("label:恢复已归档会话 NSH 外壳改版"), { timeout: 4000 });
  await dismissNotifications(app);

  await app.press("label:打开会话 NSH 外壳改版");
  await app.waitUntil(() => app.shows("label:更多会话操作"), { timeout: 4000 });
  await app.press("label:更多会话操作");
  await app.press("删除会话");
  await app.waitUntil(() => app.shows("label:确认删除"), { timeout: 4000 });
  await app.press("label:确认删除");
  await app.waitUntil(() => !app.texts().includes("NSH 外壳改版"), { timeout: 4000 });

  // 新会话发送触发 ACP 权限请求 → 确认卡片 → 允许本次 → 回合继续并结算
  await app.keyboard.press("mod+n");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));
  await app.type("text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）", "需要审批");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((text) => text.includes("需要你的确认")), { timeout: 4000 });
  expect(app.texts()).toContain("写入 README.md");
  expect(app.texts()).toContain("允许本次");
  expect(app.texts()).toContain("始终允许");
  expect(app.texts()).toContain("拒绝");
  await app.press("label:允许本次");
  await app.waitUntil(() => app.texts().some((text) => text.includes("审批通过，已完成。")), { timeout: 4000 });
  await app.waitUntil(() => !app.texts().some((text) => text.includes("需要你的确认")), { timeout: 4000 });

  // 设置：Ctrl+, 打开单页设置；验证「后台进程与内存」策略控制，再进入 ACP 预设库
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  expect(app.texts()).toContain("后台进程与内存");
  await app.press("label:后台空闲保留上限：2 个");
  await app.waitUntil(() => app.texts().includes("后台空闲保留上限已设为 2 个"), { timeout: 4000 });
  await app.press("label:闲置超时回收：10 分钟");
  await app.waitUntil(() => app.texts().includes("闲置超时回收已设为 10 分钟"), { timeout: 4000 });
  expect(app.texts()).toContain("ACP 工具");
  await app.press("设置分类 ACP 工具");
  await app.waitUntil(() => app.texts().includes("预设库 · 2"));
  await app.press("ACP 预设库");
  await app.waitUntil(() => app.texts().includes("Claude Agent"));
  await app.press("label:添加 >> nth=0");
  await app.waitUntil(() => app.texts().includes("已添加 · 1"), { timeout: 4000 });
  expect(app.texts()).toContain("已添加 Claude Agent");
  await app.press("已添加的 ACP 工具");
  await app.waitUntil(() => app.texts().includes("Claude Agent"));
  expect(app.texts()).toContain("默认工具");
  expect(app.texts()).toContain("npx -y @agentclientprotocol/claude-agent-acp");

  // 设置：会话导入扫描 Codex → 夹具外部会话 → 导入报告
  await app.press("设置分类 会话导入");
  await app.waitUntil(() => app.texts().includes("扫描会话"));
  await app.press("扫描会话");
  await app.waitUntil(() => app.texts().some((text) => text.includes("找到 1 个会话")), { timeout: 4000 });
  expect(app.texts()).toContain("夹具外部会话");
  await app.press("label:导入所选 (1)");
  await app.waitUntil(() => app.texts().some((text) => text.includes("导入完成：成功 1 个")), { timeout: 4000 });

  // 设置：外部 ACP 会话发现（session/list）→ 取消勾选第二个 → 导入选中项 → 重扫标记已导入
  await app.press("扫描 ACP 会话");
  await app.waitUntil(() => app.texts().some((text) => text.includes("找到 2 个会话")), { timeout: 4000 });
  expect(app.texts()).toContain("外部 ACP 会话一");
  expect(app.texts()).toContain("外部 ACP 会话二");
  await app.press("label:选择 ACP 会话 外部 ACP 会话二");
  await app.waitUntil(() => app.shows("label:导入 ACP 会话 (1)"), { timeout: 4000 });
  await app.press("label:导入 ACP 会话 (1)");
  await app.waitUntil(() => app.texts().some((text) => text.includes("ACP 导入完成：成功 1 个")), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("已导入"), { timeout: 4000 });

  // 关闭设置，打开 Git 面板：切换分支 → 两步确认丢弃单个文件 → 全部暂存 → 提交 → 干净
  await app.press("关闭设置");
  await app.waitUntil(() => !app.shows("label:关闭设置"));
  await dismissNotifications(app);
  await app.press("Git");
  await app.waitUntil(() => app.texts().includes("全部暂存"), { timeout: 4000 });

  await app.press("label:切换分支");
  await app.waitUntil(() => app.shows("label:切换到分支 main"), { timeout: 4000 });
  await app.press("label:切换到分支 main");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已切换到分支 main")), { timeout: 4000 });
  await app.waitUntil(() => !app.shows("label:切换到分支 main"));
  await dismissNotifications(app);

  await app.press("label:切换分支");
  await app.waitUntil(() => app.shows("label:切换到分支 nsh"), { timeout: 4000 });
  await app.press("label:切换到分支 nsh");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已切换到分支 nsh")), { timeout: 4000 });
  await dismissNotifications(app);

  await app.press("label:丢弃 ui/AppShell.tsx");
  await app.waitUntil(() => app.shows("label:确认丢弃"), { timeout: 4000 });
  await app.press("label:确认丢弃");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已丢弃工作区改动")), { timeout: 4000 });
  await dismissNotifications(app);

  await app.waitUntil(() => app.texts().includes("全部暂存"), { timeout: 4000 });
  await app.press("全部暂存");
  await app.waitUntil(() => app.texts().includes("已暂存 1 项"), { timeout: 4000 });
  await app.type("text:提交信息，例如：feat: 完成 Git 暂存与提交", "fixture: commit all");
  await app.press("提交");
  await app.waitUntil(() => app.texts().includes("干净"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("fixture: commit all")), { timeout: 4000 });
});

test("项目设置：重命名、固定、取消固定及两步确认移除", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("label:项目设置 Alpha");
  await app.press("label:项目设置 Alpha");
  await app.waitUntil(() => app.shows("label:保存名称"), { timeout: 4000 });
  await app.type("text:输入新的项目名称", "Alpha 改版");
  await app.press("label:保存名称");
  await app.waitUntil(() => app.texts().includes("项目名称已保存"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:项目设置 Alpha 改版"), { timeout: 4000 });
  await app.press("label:固定到顶部");
  await app.waitUntil(() => app.shows("label:取消固定"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("已固定项目到顶部"), { timeout: 4000 });
  await app.press("label:取消固定");
  await app.waitUntil(() => app.shows("label:固定到顶部"), { timeout: 4000 });
  const pin = app.layout("label:固定到顶部");
  const remove = app.layout("label:从工作区移除");
  if (!pin || !remove) throw new Error("缺少项目操作按钮");
  expect(remove.x + remove.width).toBe(pin.x + pin.width);
  await app.press("label:从工作区移除");
  await app.waitFor("label:取消移除");
  await app.press("label:取消移除");
  await app.waitFor("label:从工作区移除");
  await app.press("label:从工作区移除");
  await app.waitUntil(() => app.shows("label:确认移除"), { timeout: 4000 });
  await app.press("label:确认移除");
  await app.waitUntil(() => !app.shows("label:项目设置 Alpha 改版"), { timeout: 4000 });
  await app.waitUntil(() => !app.texts().includes("Alpha 改版"), { timeout: 4000 });
});

test("git remote sync shows ahead behind and supports push and pull", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.press("Git");
  await app.waitUntil(() => app.texts().some((text) => text.includes("领先 1") && text.includes("落后 1")), { timeout: 4000 });
  expect(app.texts()).toContain("origin/nsh");

  await app.press("label:推送");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已推送到远程分支")), { timeout: 4000 });
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("落后 1") && !text.includes("领先 1")),
    { timeout: 4000 },
  );

  await app.press("label:拉取");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已拉取远程更新")), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("已同步"), { timeout: 4000 });
  expect(app.texts()).toContain("origin/nsh");
});

test("git branch creation and discard all changes work end to end", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.press("Git");
  await app.waitUntil(() => app.texts().includes("全部丢弃"), { timeout: 4000 });

  // 新建分支并切换：输入名称 → 创建并切换分支 → 分支列表与顶部同步
  await app.press("label:切换分支");
  await app.waitUntil(() => app.shows("label:创建并切换分支"), { timeout: 4000 });
  await app.type("text:新分支名称…", "feature/demo");
  await app.press("label:创建并切换分支");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已创建并切换到分支 feature/demo")), { timeout: 4000 });
  await app.waitUntil(() => !app.shows("label:创建并切换分支"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("feature/demo"), { timeout: 4000 });
  await dismissNotifications(app);

  // 全部丢弃：两步确认 → 清空暂存与工作区并删除未跟踪文件
  await app.press("label:全部丢弃");
  await app.waitUntil(() => app.shows("label:确认丢弃全部"), { timeout: 4000 });
  expect(app.texts().some((text) => text.includes("操作不可恢复"))).toBe(true);
  await app.press("label:取消丢弃");
  await app.waitUntil(() => !app.shows("label:确认丢弃全部"), { timeout: 4000 });
  await app.press("label:全部丢弃");
  await app.waitUntil(() => app.shows("label:确认丢弃全部"), { timeout: 4000 });
  await app.press("label:确认丢弃全部");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已丢弃全部工作区改动并重置暂存区")), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("工作区干净，没有未提交的改动。"), { timeout: 4000 });
  await app.waitUntil(() => !app.texts().includes("全部丢弃"), { timeout: 4000 });
});

test("simulated updater supports check, cancel, download, install, auto download and reset", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));

  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"), { timeout: 4000 });
  await app.press("设置分类 软件更新");
  await app.waitUntil(() => app.texts().some((text) => text.includes("本地模拟发布通道")), { timeout: 4000 });
  expect(app.texts()).toContain("模拟发布");

  // 重置模拟状态，关闭自动下载，验证手动检测 → 下载 → 取消 → 再下载 → 安装
  await app.press("label:重置模拟更新");
  await app.waitUntil(() => app.texts().includes("尚未检测更新"), { timeout: 4000 });
  await app.press("label:检测到更新后自动下载");
  await app.wait(120);
  await app.press("label:检测更新");
  await app.waitUntil(() => app.texts().includes("发现新版本"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("v0.2.0"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:下载模拟更新"), { timeout: 4000 });
  expect(app.texts().some((text) => text.includes("约 82.4 MB"))).toBe(true);

  await app.press("label:下载模拟更新");
  await app.waitUntil(() => app.texts().some((text) => text.includes("正在下载 v0.2.0")), { timeout: 4000 });
  await app.wait(80);
  await app.press("label:取消下载模拟更新");
  await app.waitUntil(() => app.shows("label:下载模拟更新"), { timeout: 4000 });

  await app.press("label:下载模拟更新");
  await app.waitUntil(() => app.shows("label:重启并安装模拟更新"), { timeout: 4000 });
  expect(app.texts().some((text) => text.includes("已下载并完成模拟校验"))).toBe(true);
  expect(app.texts()).toContain("新增会话右键菜单：停止回答、关闭 Agent、重命名、归档与删除");
  await app.press("label:重启并安装模拟更新");
  await app.waitUntil(() => app.texts().some((text) => text.includes("模拟安装完成，已切换到 v0.2.0")), { timeout: 4000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("真实程序版本 v0.1.0")), { timeout: 4000 });

  // 开启自动下载：检测后直接进入下载就绪，再模拟安装
  await app.press("label:检测到更新后自动下载");
  await app.wait(120);
  await app.press("label:检测更新");
  await app.waitUntil(() => app.texts().some((text) => text.includes("正在自动下载")), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:重启并安装模拟更新"), { timeout: 4000 });
  await app.press("label:重启并安装模拟更新");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已更新到 v0.3.0")), { timeout: 4000 });
  expect(app.texts().some((text) => text.includes("已通过模拟安装切换到 v0.3.0"))).toBe(true);

  // 测试版通道：生成 beta 版本；最后重置回真实版本
  await app.press("label:重置模拟更新");
  await app.waitUntil(() => app.texts().includes("尚未检测更新"), { timeout: 4000 });
  await app.press("label:更新通道 测试版");
  await app.waitUntil(() => app.shows("label:更新通道 测试版"), { timeout: 4000 });
  await app.press("label:检测到更新后自动下载");
  await app.wait(120);
  await app.press("label:检测更新");
  await app.waitUntil(() => app.texts().includes("v0.2.0-beta.1"), { timeout: 4000 });
  await app.press("label:重置模拟更新");
  await app.waitUntil(() => app.texts().includes("尚未检测更新"), { timeout: 4000 });
  await app.press("label:更新通道 稳定版");
  await app.wait(100);

  await app.press("关闭设置");
  await app.waitUntil(() => !app.shows("label:关闭设置"), { timeout: 4000 });
});

test("session context menu supports pin, rename, copy path, archive, stop, close agent and delete", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));
  await app.press("label:活动");
  await app.waitUntil(() => app.shows("label:会话 修复登录"), { timeout: 4000 });
  const menuOpen = () => app.texts().includes("重命名") && app.texts().includes("删除会话");
  const openMenu = async (title: string) => {
    await app.rightClick(`label:会话 ${title}`);
    await app.waitUntil(menuOpen, { timeout: 4000 });
  };
  const menuClosed = async () => {
    await app.waitUntil(() => !app.texts().includes("删除会话"), { timeout: 4000 });
  };
  const expectDisabled = async (label: string) => {
    let message = "";
    try {
      await app.press(label);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("disabled");
  };

  // 无文件路径的会话：菜单项齐全；复制路径 / 停止回答 / 关闭 Agent 为禁用态（菜单保持打开）
  await openMenu("修复登录");
  const firstLabels = app.texts();
  for (const label of ["重命名", "复制会话", "导出 HTML", "导出 Markdown", "固定到聊天", "停止回答", "关闭 Agent", "复制会话路径", "归档会话", "删除会话"]) {
    expect(firstLabels).toContain(label);
  }
  await expectDisabled("复制会话");
  await expectDisabled("导出 HTML");
  await expectDisabled("导出 Markdown");
  await expectDisabled("复制会话路径");
  await expectDisabled("停止回答");
  await expectDisabled("关闭 Agent");
  expect(menuOpen()).toBe(true);
  expect(app.texts().some((text) => text.includes("已复制会话文件路径"))).toBe(false);
  await app.keyboard.press("escape");
  await menuClosed();

  // 复制会话文件路径
  await openMenu("重构 PiDeck");
  await app.press("复制会话路径");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已复制会话文件路径")), { timeout: 4000 });
  expect(app.clipboard()).toBe("C:\\sessions\\s1.jsonl");

  // 导出 HTML：写入 NSH 状态目录并自动复制导出文件路径
  await openMenu("重构 PiDeck");
  await app.press("导出 HTML");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已导出 HTML 并复制路径")), { timeout: 4000 });
  expect(app.clipboard()).toBe("C:\\fixture\\nsh-state\\exports\\s1.html");

  // 导出 Markdown：同样复制导出路径
  await openMenu("重构 PiDeck");
  await app.press("导出 Markdown");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已导出 Markdown 并复制路径")), { timeout: 4000 });
  expect(app.clipboard()).toBe("C:\\fixture\\nsh-state\\exports\\s1.md");

  // 复制会话：生成“副本”会话并保留原会话内容，可在头部继续复制/导出
  await openMenu("重构 PiDeck");
  await app.press("复制会话");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已复制会话：重构 PiDeck 副本")), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:会话 重构 PiDeck 副本"), { timeout: 4000 });
  await dismissNotifications(app);
  await app.press("label:会话 重构 PiDeck 副本");
  await app.waitUntil(() => app.shows("label:更多会话操作"), { timeout: 4000 });
  await app.press("label:更多会话操作");
  expect(app.texts()).toContain("复制会话");
  expect(app.texts()).toContain("导出 HTML");
  await app.keyboard.press("escape");
  await menuClosed();
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。")),
    { timeout: 4000 },
  );
  expect(app.texts()).toContain("重构 PiDeck 副本");

  // 切回原会话验证消息操作
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:更多会话操作"), { timeout: 4000 });

  // 消息级动作：复制用户消息、复制助手正文（不含思考与工具输出）
  await app.press("label:复制消息 1");
  await app.waitUntil(() => app.texts().includes("已复制消息"), { timeout: 4000 });
  expect(app.clipboard()).toBe("继续重构 PiDeck 的 NSH 外壳，先把会话视图补齐。");
  await app.press("label:复制回复 2");
  await app.waitUntil(() => app.texts().includes("已复制回复"), { timeout: 4000 });
  expect(app.clipboard()).toContain("已读取 `ui/AppShell.tsx`，三栏结构确认完毕。");
  expect(app.clipboard()).not.toContain("nsh check");
  await dismissNotifications(app);

  // 会话内搜索：Ctrl+F 打开，统计命中并在匹配消息间循环切换
  await app.keyboard.press("mod+f");
  await app.waitUntil(() => app.shows("text:在当前会话中查找…"), { timeout: 4000 });
  await app.type("text:在当前会话中查找…", "继续");
  await app.waitUntil(() => app.texts().includes("1 / 2"), { timeout: 4000 });
  await app.press("label:下一个搜索匹配");
  await app.waitUntil(() => app.texts().includes("2 / 2"), { timeout: 4000 });
  await app.press("label:上一个搜索匹配");
  await app.waitUntil(() => app.texts().includes("1 / 2"), { timeout: 4000 });
  await app.press("label:清空搜索关键词");
  await app.type("text:在当前会话中查找…", "不存在的词");
  await app.waitUntil(() => app.texts().includes("无匹配"), { timeout: 4000 });
  await app.press("label:关闭会话内搜索");
  await app.waitUntil(() => !app.shows("text:在当前会话中查找…"), { timeout: 4000 });
  await app.press("label:在会话中查找");
  await app.waitUntil(() => app.shows("text:在当前会话中查找…"), { timeout: 4000 });
  await app.keyboard.press("mod+f");
  await app.waitUntil(() => !app.shows("text:在当前会话中查找…"), { timeout: 4000 });

  // 从助手消息分叉：新会话只保留到该消息为止的历史，并自动打开
  await app.press("label:从此处分叉 2");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已从此处分叉：重构 PiDeck · 分叉")), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:会话 重构 PiDeck · 分叉"), { timeout: 4000 });
  await app.waitUntil(
    () => app.texts("id:timeline-column").some((text) => text.includes("已读取 ui/AppShell.tsx，三栏结构确认完毕。")),
    { timeout: 4000 },
  );
  expect(app.texts()).toContain("重构 PiDeck · 分叉");
  expect(app.texts().some((text) => text.includes("好，继续。"))).toBe(false);
  expect(app.texts().some((text) => text.includes("测试全部通过"))).toBe(false);
  await app.press("label:会话 重构 PiDeck");
  await app.waitUntil(() => app.shows("label:更多会话操作"), { timeout: 4000 });

  // 固定到聊天 → 再次右键显示“取消固定”
  await openMenu("重构 PiDeck");
  await app.press("固定到聊天");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已固定到聊天")), { timeout: 4000 });
  await openMenu("重构 PiDeck");
  expect(app.texts()).toContain("取消固定");
  await app.press("重命名");
  await menuClosed();
  await app.waitUntil(() => app.shows("label:保存标题"), { timeout: 4000 });
  await app.type("text:输入新的会话标题", "右键菜单会话");
  await app.press("label:保存标题");
  await app.waitUntil(() => !app.shows("label:保存标题"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("右键菜单会话"), { timeout: 4000 });

  // 右键归档 → 在已归档区右键恢复（归档行固定禁用）
  await openMenu("右键菜单会话");
  await app.press("归档会话");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已归档会话")), { timeout: 4000 });
  await app.press("label:已归档会话");
  await app.waitUntil(() => app.shows("label:恢复已归档会话 右键菜单会话"), { timeout: 4000 });
  await openMenu("右键菜单会话");
  expect(app.texts()).toContain("恢复会话");
  await expectDisabled("固定到聊天");
  expect(menuOpen()).toBe(true);
  await app.press("恢复会话");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已恢复会话")), { timeout: 4000 });

  // 打开会话并触发运行中的审批 → 右键停止回答 → 右键关闭 Agent
  await app.press("label:会话 右键菜单会话");
  await app.waitUntil(() => app.shows("text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）"), { timeout: 4000 });
  await app.type("text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）", "需要审批");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((text) => text.includes("需要你的确认")), { timeout: 4000 });
  await openMenu("右键菜单会话");
  await app.press("停止回答");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已停止生成")), { timeout: 4000 });

  await openMenu("右键菜单会话");
  await app.press("关闭 Agent");
  await menuClosed();
  await app.waitUntil(() => app.texts().some((text) => text.includes("已关闭 Agent，会话记录保留")), { timeout: 4000 });
  await openMenu("右键菜单会话");
  await expectDisabled("停止回答");
  await expectDisabled("关闭 Agent");
  expect(menuOpen()).toBe(true);
  await app.keyboard.press("escape");
  await menuClosed();

  // 右键删除会话：确认弹窗 → 会话从列表移除
  await openMenu("右键菜单会话");
  await app.press("删除会话");
  await app.waitUntil(() => app.shows("label:确认删除"), { timeout: 4000 });
  await app.press("label:确认删除");
  await app.waitUntil(() => !app.texts().includes("右键菜单会话"), { timeout: 4000 });
});

test("terminal drawer runs commands, manages tabs, and file watcher refreshes changed files and git", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.waitUntil(() => app.texts().includes("重构 PiDeck"));

  // 打开终端抽屉：自动创建首个终端标签
  await app.press("终端");
  await app.waitUntil(() => app.shows("label:终端标签 终端 1"), { timeout: 4000 });
  // 模拟 ConPTY 初始光标查询，只有收到 NSH 的应答后才出现提示符。
  const prompt = "PS C:\\work\\alpha>";
  await app.waitUntil(() => app.texts().includes(prompt), { timeout: 4000 });
  expect(app.shows("label:停止终端进程")).toBe(true);
  expect(app.texts().some((text) => text.includes("PowerShell 7 · C:\\work\\alpha"))).toBe(true);

  // 按键到达模拟 PTY 后才能回显，回车前不得提前执行。
  for (const key of "version") await app.keyboard.press(key);
  await app.waitUntil(() => app.texts().includes(`${prompt} version`), { timeout: 4000 });
  expect(app.texts().includes("PiDeck Terminal Fixture 1.0")).toBe(false);
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("PiDeck Terminal Fixture 1.0"), { timeout: 4000 });
  expect(app.texts().filter((text) => text === `${prompt} version`).length).toBe(1);
  for (const key of ["s", "i", "z", "e", "enter"]) await app.keyboard.press(key);
  await app.waitUntil(() => app.texts().some((text) => /^[1-9]\d*x[1-9]\d*$/.test(text)), { timeout: 4000 });

  // 停止终端：保留退出码、隐藏停止按钮、切到只读模式
  await app.press("label:停止终端进程");
  await app.waitUntil(() => app.texts().join("").includes("[进程已退出，代码 1]"), { timeout: 4000 });
  await app.waitUntil(() => !app.shows("label:停止终端进程"), { timeout: 4000 });
  await app.keyboard.press("a");
  expect(app.texts().join("").includes("[进程已退出，代码 1]")).toBe(true);
  await dismissNotifications(app);

  // 重启终端：清空旧输出并可继续执行
  await app.press("label:重启终端");
  await app.waitUntil(() => app.shows("label:停止终端进程"), { timeout: 4000 });
  await dismissNotifications(app);
  expect(app.texts().some((text) => text.includes("PiDeck Terminal Fixture 1.0"))).toBe(false);
  await app.waitUntil(() => app.texts().includes(prompt), { timeout: 4000 });
  await app.paste("label:终端命令输入", { text: "version" });
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().some((text) => text.includes("PiDeck Terminal Fixture 1.0")), { timeout: 4000 });

  // 多标签：从 shell 选择器新建命令提示符终端
  await app.press("label:选择终端类型");
  await app.waitUntil(() => app.shows("label:新建 命令提示符 终端"), { timeout: 4000 });
  await app.press("label:新建 命令提示符 终端");
  await app.waitUntil(() => app.shows("label:终端标签 终端 2"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().some((text) => text.includes("命令提示符 · C:\\work\\alpha")), { timeout: 4000 });
  expect(app.shows("label:终端标签 终端 1")).toBe(true);

  // 切换回终端 1 并关闭终端 2
  await app.press("label:终端标签 终端 1");
  await app.waitUntil(() => app.texts().some((text) => text.includes("PowerShell 7 · C:\\work\\alpha")), { timeout: 4000 });
  await app.press("label:关闭终端 终端 2");
  await app.waitUntil(() => !app.shows("label:终端标签 终端 2"), { timeout: 4000 });
  expect(app.shows("label:终端标签 终端 1")).toBe(true);

  // 终端里写入文件 → 后台文件指纹触发文件树与 Git 自动刷新
  await app.paste("label:终端命令输入", { text: "echo auto-refresh > auto.txt" });
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().join("").includes("echo auto-refresh > auto.txt"), { timeout: 4000 });
  await app.press("文件");
  await app.waitUntil(() => app.shows("label:文件 auto.txt"), { timeout: 9000 });
  await app.press("Git");
  await app.waitUntil(() => app.texts().includes("auto.txt"), { timeout: 4000 });

  // 关闭最后一个标签后可从空状态重新创建
  await app.press("终端");
  await app.waitUntil(() => app.shows("label:终端标签 终端 1"), { timeout: 4000 });
  await app.press("label:关闭终端 终端 1");
  await app.waitUntil(() => app.texts().some((text) => text.includes("当前项目还没有终端标签")), { timeout: 4000 });
  await app.press("label:打开第一个终端");
  await app.waitUntil(() => app.shows("label:终端标签 终端 1"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:停止终端进程"), { timeout: 4000 });
});