import { expect, open, test } from "nsh/test";
import { fileTrigger, referenceText, projectFilePath } from "./ui/fileReferences";

const preview = () => open("./testing/ComposerPreview.tsx", { width: 640, height: 450, platform: "windows" });
const field = "id:composer-input";
const input = "text:给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）";

test("粘贴文件只插入一次相对引用，保留中文与空格，不带出项目外路径", async () => {
  const app = await preview();
  await app.paste(input, {
    text: "C:\\work\\alpha\\文 档.md",
    uris: ["file:///c:/work/alpha/%E6%96%87%20%E6%A1%A3.md", "file:///C:/work/alpha/src/a.ts", "file:///C:/work/alpha2/key"],
  });
  expect(app.value(field)).toBe('@"文 档.md" @src/a.ts ');
  expect(app.texts("id:notice").join("")).toContain("跳过");
  expect(app.texts("id:count")).toContain("0");
});

test("拖入本地文件替换选区，不触发发送", async () => {
  const app = await preview();
  await app.type(input, "替换我");
  await app.keyboard.press("mod+a");
  await app.dropFiles(field, ["file:///C:/work/alpha/main.ts"]);
  expect(app.value(field)).toBe("@main.ts ");
  expect(app.texts("id:count")).toContain("0");
});

const png = new URL("./assets/pideck-app-icon.png", import.meta.url).href;

test("拖入图片可直接排队，不插入本地路径", async () => {
  const app = await preview();
  await app.dropFiles(input, [png]);
  await app.waitFor("label:加入队列");
  await app.press("label:加入队列");
  expect(app.texts("id:count")).toContain("1");
  expect(app.shows("label:移除图片 1")).toBe(false);
  expect(app.shows("1 张图片")).toBe(true);
});

test("截图同时带有失效的临时路径时只添加一次图片，保留同批项目文件引用", async () => {
  const app = await preview();
  await app.paste(field, {
    files: [png],
    text: "C:\\work\\alpha\\expired-screenshot.png",
    uris: ["file:///C:/work/alpha/expired-screenshot.png", "file:///C:/work/alpha/src/a.ts"],
  });
  await app.waitUntil(() => app.shows("label:查看图片 1") || !!app.texts("id:notice").join(""));
  expect(app.texts("id:notice").join("")).toBe("");
  expect(app.shows("label:查看图片 1")).toBe(true);
  expect(app.shows("label:查看图片 2")).toBe(false);
  expect(app.value(field)).toBe("@src/a.ts ");
});

test("拖入失效图片路径时提示文件不可读，保留原草稿和附件", async () => {
  const app = await preview();
  await app.type(input, "原文");
  await app.paste(field, { files: [png] });
  await app.waitFor("label:查看图片 1");
  await app.dropFiles(field, ["file:///C:/work/alpha/expired-screenshot.png"]);
  await app.waitUntil(() => !!app.texts("id:notice").join(""));
  expect(app.texts("id:notice").join("")).toContain("无法读取图片文件");
  expect(app.shows("label:查看图片 1")).toBe(true);
  expect(app.value(field)).toBe("原文");
});

test("粘贴单张预览和多张图片路径时保留多选，超过张数显示原校验提示", async () => {
  const app = await preview();
  await app.paste(field, { files: [png], uris: [png, png] });
  await app.waitFor("label:查看图片 2");
  await app.paste(field, { files: [png, png, png] });
  await app.waitFor("每条消息最多添加 4 张图片");
  expect(app.shows("label:查看图片 3")).toBe(false);
});

test("粘贴截图可查看、移除，保留文字草稿", async () => {
  const app = await preview();
  await app.type(input, "原文");
  await app.paste(field, { files: [png] });
  await app.waitFor("label:查看图片 1");
  await app.press("label:查看图片 1");
  await app.waitFor("label:关闭图片预览");
  await app.keyboard.press("escape");
  await app.press("label:移除图片 1");
  expect(app.shows("label:查看图片 1")).toBe(false);
  expect(app.value(field)).toBe("原文");
});

test("句中 @ 补全只替换当前片段，保留前后文字和已有空格", () => {
  const text = "看 @hell 后文";
  const token = fileTrigger(text, 5)!;
  expect(token.query).toBe("hell");
  const inserted = referenceText(text, token.start, token.end, ["src/hello world.ts"]);
  expect(text.slice(0, token.start) + inserted + text.slice(token.end)).toBe('看 @"src/hello world.ts" 后文');
  expect(fileTrigger("me@example.com", 6)).toBe(null);
  expect(fileTrigger('@"hello world.ts"', 3)).toBe(null);
});

test("只接受当前项目的文件 URL，拒绝越界路径、畸形编码和同名前缀", () => {
  expect(projectFilePath("/app", "file:///app/src/main.ts")).toBe("src/main.ts");
  expect(projectFilePath("/app", "file:///app2/main.ts")).toBe(null);
  expect(projectFilePath("/app", "file:///app/%2e%2e/key")).toBe(null);
  expect(projectFilePath("/app", "file:///app/bad%zz")).toBe(null);
  expect(projectFilePath("/app", "file:///app/a%0Ab")).toBe(null);
  expect(projectFilePath("/app", "https://example.org/app/main.ts")).toBe(null);
});

test("Tab 确认含空格的文件名，并关闭建议菜单", async () => {
  const app = await preview();
  await app.type(input, "看 @hell");
  await app.waitFor("label:引用文件 src/hello world.ts", { timeout: 1500 });
  await app.keyboard.press("tab");
  expect(app.value(field)).toBe('看 @"src/hello world.ts" ');
  expect(app.shows("引用文件")).toBe(false);
});

test("文件搜索出错可以按 Esc 关闭，Enter 不会误排队", async () => {
  const app = await preview();
  await app.type(input, "@bad");
  await app.waitUntil(() => app.shows("文件搜索失败，请重新输入关键词"));
  await app.keyboard.press("enter");
  expect(app.texts("id:count")).toContain("0");
  await app.keyboard.press("escape");
  expect(app.shows("引用文件")).toBe(false);
  expect(app.value(field)).toBe("@bad");
});

test("文件抽屉可直接拖到对话输入框", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.shows("文件"));
  await app.press("文件");
  await app.waitUntil(() => app.shows("label:文件 README.md"));
  await app.drag("label:文件 README.md", "text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）");
  expect(app.value(field)).toBe("@README.md ");
});

test("逐条切换时机、编辑和撤回，不覆盖输入草稿", async () => {
  const app = await preview();
  await app.type(input, "原消息");
  await app.keyboard.press("enter");
  await app.type(input, "未写完");
  await app.press("label:下次调用 1");
  expect(app.texts("id:count")).toContain("1");
  expect(app.shows("label:打断并发送 1")).toBe(true);
  await app.press("label:编辑排队消息 1");
  expect(app.value("id:queue-input-1")).toBe("原消息");
  await app.type("id:queue-input-1", "补充");
  await app.press("label:保存排队消息 1");
  expect(app.shows("原消息补充")).toBe(true);
  await app.press("label:本轮结束 1");
  await app.press("label:取消排队 1");
  await app.waitUntil(() => app.texts("id:count").includes("0"));
  expect(app.value(field)).toBe("未写完");
});

test("生成时 Enter 加入队列，可以单独取消，不影响新草稿", async () => {
  const app = await preview();
  await app.type(input, "下一条消息");
  await app.keyboard.press("enter");
  expect(app.texts("id:count")).toContain("1");
  await app.type(input, "未写完");
  await app.press("label:取消排队 1");
  expect(app.texts("id:count")).toContain("0");
  expect(app.value(field)).toBe("未写完");
});

test("首行方向键浏览用户消息，到底恢复原稿，编辑历史后退出浏览", async () => {
  const app = await preview();
  await app.type(input, "ab");
  await app.keyboard.press("up");
  expect(app.value(field)).toBe("最近的问题");
  await app.keyboard.press("up");
  expect(app.value(field)).toBe("第一条");
  await app.keyboard.press("down");
  expect(app.value(field)).toBe("最近的问题");
  await app.keyboard.press("down");
  await app.keyboard.press("x");
  expect(app.value(field)).toBe("abx");
  await app.keyboard.press("up");
  await app.keyboard.press("x");
  await app.keyboard.press("down");
  expect(app.value(field)).toBe("最近的问题x");
});

test("第二行按上不切换历史，Alt 上仍可浏览并还原多行草稿", async () => {
  const app = await preview();
  await app.type(input, "abc");
  await app.keyboard.press("shift+enter");
  await app.keyboard.press("x");
  await app.keyboard.press("up");
  expect(app.value(field)).toBe("abc\nx");
  await app.keyboard.press("alt+up");
  expect(app.value(field)).toBe("最近的问题");
  await app.keyboard.press("escape");
  expect(app.value(field)).toBe("abc\nx");
});

test("选中文字时按上不替换草稿", async () => {
  const app = await preview();
  await app.type(input, "x");
  await app.keyboard.press("mod+a");
  await app.keyboard.press("up");
  expect(app.value(field)).toBe("x");
});

test("Alt 上下键只浏览用户输入，回到底部还原草稿，普通方向键不接管多行编辑", async () => {
  const app = await preview();
  await app.type(input, "原草稿");
  await app.keyboard.press("shift+enter");
  await app.keyboard.press("up");
  expect(app.texts("id:length")).toContain("4");
  await app.keyboard.press("alt+up");
  expect(app.shows("最近的问题")).toBe(true);
  await app.keyboard.press("alt+up");
  expect(app.shows("第一条")).toBe(true);
  await app.keyboard.press("alt+down");
  await app.keyboard.press("alt+down");
  expect(app.shows("最近的问题")).toBe(false);
  expect(app.texts("id:length")).toContain("4");
  expect(app.texts("id:count")).toContain("0");
});

test("直接将历史消息排队，不覆盖原草稿", async () => {
  const app = await preview();
  await app.type(input, "原草稿");
  await app.keyboard.press("alt+up");
  await app.keyboard.press("enter");
  expect(app.texts("id:count")).toContain("1");
  expect(app.texts("id:length")).toContain("3");
  expect(app.shows("原草稿")).toBe(true);
});

test("选中后粘贴多行替换原文，继续输入接在粘贴末尾", async () => {
  const app = await preview();
  await app.type(input, "替换我");
  await app.keyboard.press("mod+a");
  await app.paste(field, { text: "第一行\r\n第二行😀\r\n最后" });
  await app.keyboard.press("x");
  expect(app.value(field)).toBe("第一行\n第二行😀\n最后x");
  expect(app.texts("id:count")).toContain("0");
});

test("短文本原样插入，达到 5000 字符时替换为可编辑的文件引用，排队保留引用", async () => {
  const app = await preview();
  const text = "日志行\n".repeat(1250);
  await app.paste(input, { text: text.slice(1) });
  expect(app.value(field)).toBe(text.slice(1));
  await app.keyboard.press("mod+a");
  await app.paste(field, { text });
  await app.waitUntil(() => app.value(field)?.startsWith("@paste-") === true);
  const ref = app.value(field)!;
  expect(/^@paste-[0-9a-f]+\.txt $/.test(ref)).toBe(true);
  await app.keyboard.press("x");
  expect(app.value(field)).toBe(ref + "x");
  await app.keyboard.press("enter");
  expect(app.texts("id:count")).toContain("1");
  expect(app.shows(ref + "x")).toBe(true);
});

test("保存长文本失败时不丢失原文，也不提交消息", async () => {
  const app = await preview();
  const text = "写入失败".repeat(1250);
  await app.paste(input, { text });
  await app.waitUntil(() => app.value(field) === text);
  expect(app.texts("id:notice").join("")).toContain("已直接粘贴原文");
  expect(app.texts("id:count")).toContain("0");
});

test("多行粘贴不触发提交，输入区限高且保留全部字符", async () => {
  const app = await preview();
  const text = "保留这一行的全部内容。\n".repeat(300);
  await app.paste(input, { text });
  expect(app.texts("id:length")).toContain(String(text.length));
  expect(app.texts("id:count")).toContain("0");
  expect(app.layout("label:停止生成")!.y < 420).toBe(true);
});

test("Shift+Enter 连续换行时隐藏旧行的自绘光标，继续输入仍在新行并恢复光标", async () => {
  const app = await preview();
  await app.type(input, "第一行");
  for (let i = 0; i < 2; i++) {
    await app.keyboard.press("shift+enter");
    expect(app.viewStyle("id:composer-caret")?.opacity).toBe(0);
  }
  await app.keyboard.press("x");
  expect(app.value(field)).toBe("第一行\n\nx");
  expect(app.viewStyle("id:composer-caret")!.opacity > 0).toBe(true);
  expect(app.texts("id:count")).toContain("0");
});

test("输入光标直接跟随文字，只保留固定细线，不产生拖影或缩放", async () => {
  const app = await preview();
  await app.type(input, "Hello 打字");
  const before = app.layout("id:composer-caret")!;
  await app.keyboard.press("x");
  const after = app.layout("id:composer-caret")!;
  expect(after.x).toBeGreaterThan(before.x);
  expect(after.width).toBe(2);
  expect(after.height).toBe(before.height);
  expect(before.width).toBe(after.width);
  expect(app.layout("id:composer-caret-trail")).toBeNull();
  expect(app.value(field)).toBe("Hello 打字x");
});

test("运行状态、计时和步数同行，带待办与子代理时折叠区只占两行", async () => {
  const app = await open("./testing/PreparingSendPreview.tsx", { width: 776, height: 480, platform: "windows" });
  await app.press("label:加载待办");
  await app.press("label:运行工具");
  await app.waitUntil(() => !!app.layout("id:timeline-live-activity-bar"));
  expect(app.texts()).toContain("已完成 1 步");
  expect(app.texts()).toContain("待办 0/1");
  expect(app.texts()).toContain("子代理 0/1");
  for (const width of [776, 446]) {
    await app.setViewport(width, 480);
    await app.waitUntil(() => app.layout("id:timeline-status-dock")!.width <= width);
    const dock = app.layout("id:timeline-status-dock")!;
    const bar = app.layout("id:timeline-live-activity-bar")!;
    const timing = app.layout("id:timeline-live-timing")!;
    expect(dock.height).toBeLessThanOrEqual(60);
    expect(timing.y).toBeGreaterThanOrEqual(bar.y);
    expect(timing.y + timing.height).toBeLessThanOrEqual(bar.y + bar.height);
    expect(timing.clipped).toBe(false);
  }
  await app.press("label:展开会话进度");
  expect(app.texts()).toContain("核查上下文压缩");
  await app.press("label:收起会话进度");
  expect(app.layout("id:timeline-status-dock")!.height).toBeLessThanOrEqual(60);
});

test("/compact 状态位于待办上方且只显示一次，完成后继续排队的普通消息", async () => {
  const app = await open("./testing/PreparingSendPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.press("label:加载回复");
  await app.press("label:加载待办");
  await app.type(input, "/compact 聚焦接口");
  await app.keyboard.press("enter");
  const starting = app.layout("text:正在启动 Agent，准备压缩上下文…")!;
  expect(starting).not.toBeNull();
  expect(starting.y + starting.height).toBeLessThan(app.layout("id:timeline-status-dock")!.y);
  await app.press("label:完成启动");
  await app.waitUntil(() => app.shows("正在压缩上下文…"));
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await app.press("label:切换暗色");
    const status = app.layout("text:正在压缩上下文…")!;
    const progress = app.layout("id:timeline-status-dock")!;
    expect(status).not.toBeNull();
    expect(progress).not.toBeNull();
    expect(status.y + status.height).toBeLessThan(progress.y);
    expect(status.x).toBeGreaterThanOrEqual(progress.x);
    expect(progress.y + progress.height).toBeLessThan(app.layout("id:composer-input")!.y);
  }
  expect(app.shows("正在思考…")).toBe(false);
  expect(app.layout("label:停止生成")).toBeNull();
  expect(app.texts().filter((text) => text === "正在压缩上下文…").length).toBe(1);
  await app.type(input, "继续检查接口");
  await app.keyboard.press("enter");
  expect(app.texts("id:sent-count")).toContain("sent:0");
  await app.press("label:完成压缩");
  await app.waitUntil(() => app.texts("id:sent-count").includes("sent:1"));
  expect(app.shows("正在压缩上下文…")).toBe(false);
  expect(app.shows("正在思考…")).toBe(true);
});

test("取消 /compact 不等待普通回复的 settled，恢复草稿并解除停止状态", async () => {
  const app = await open("./testing/PreparingSendPreview.tsx", { width: 820, height: 520, platform: "windows" });
  await app.type(input, "/compact 关注测试");
  await app.keyboard.press("enter");
  await app.press("label:完成启动");
  await app.waitUntil(() => app.shows("正在压缩上下文…"));
  await app.press("label:取消压缩");
  await app.waitUntil(() => app.layout("label:发送消息") !== null);
  expect(app.shows("正在压缩上下文…")).toBe(false);
  expect(app.shows("text:/compact 关注测试")).toBe(true);
});

test("Agent 启动期间输入即可直接发送，且在时间线展示启动等待提示并在就绪后自动发出", async () => {
  const app = await open("./testing/PreparingSendPreview.tsx", { width: 820, height: 520, platform: "windows" });
  await app.type(input, "不用等启动，先发出去");
  await app.waitUntil(() => app.texts("id:preparing-flag").includes("prep:1"));
  expect(app.shows("启动中…")).toBe(true);
  expect(app.layout("label:发送消息")).not.toBeNull();

  // 按 Enter 立即发送，不用等 Agent 启动完成
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("不用等启动，先发出去"));
  expect(app.shows("正在启动 Agent，就绪后自动发送…")).toBe(true);
  expect(app.shows("等待启动…")).toBe(true);
  expect(app.layout("label:取消发送")).not.toBeNull();
  expect(app.texts("id:sent-count")).toContain("sent:0");

  // 启动完成后自动触发 chatSend，并切为常规思考态
  await app.press("label:完成启动");
  await app.waitUntil(() => app.texts("id:sent-count").includes("sent:1"));
  expect(app.texts("id:preparing-flag")).toContain("prep:0");
  expect(app.shows("正在思考…")).toBe(true);
});
