import { expect, open, test } from "nsh/test";
import {
  encodePideckFileUrl,
  extractMarkdownImages,
  isExternalWebUrl,
  isLocalImageSrc,
  linkifyLocalFilePaths,
  parseFileLinkTarget,
} from "./ui/fileLinks";

test("parseFileLinkTarget 解析 file://、相对路径、行号列号并忽略网页链接", () => {
  expect(parseFileLinkTarget("https://example.com/a.ts", "C:\\work\\alpha")).toBeNull();
  expect(parseFileLinkTarget("mailto:test@example.com", "C:\\work\\alpha")).toBeNull();
  expect(parseFileLinkTarget("#heading-1", "C:\\work\\alpha")).toBeNull();

  const fileUrl = parseFileLinkTarget("file:///C:/work/alpha/README.md#L12C4", "C:\\work\\alpha");
  expect(fileUrl?.absolutePath).toBe("C:\\work\\alpha\\README.md");
  expect(fileUrl?.relativePath).toBe("README.md");
  expect(fileUrl?.line).toBe(12);
  expect(fileUrl?.column).toBe(4);
  expect(fileUrl?.displayName).toBe("README.md:12:4");

  const relWithLine = parseFileLinkTarget("src/main.ts:42:8", "C:\\work\\alpha");
  expect(relWithLine?.absolutePath).toBe("C:\\work\\alpha\\src\\main.ts");
  expect(relWithLine?.relativePath).toBe("src/main.ts");
  expect(relWithLine?.line).toBe(42);
  expect(relWithLine?.column).toBe(8);
  expect(relWithLine?.displayName).toBe("main.ts:42:8");

  const wrapped = parseFileLinkTarget(encodePideckFileUrl("ui/Drawer.tsx:10"), "/repo/app");
  expect(wrapped?.absolutePath).toBe("/repo/app/ui/Drawer.tsx");
  expect(wrapped?.relativePath).toBe("ui/Drawer.tsx");
  expect(wrapped?.line).toBe(10);

  expect(isExternalWebUrl("https://pideck.dev")).toBe(true);
  expect(isExternalWebUrl("file:///C:/a.ts")).toBe(false);
  expect(isLocalImageSrc("assets/arch.png")).toBe(true);
  expect(isLocalImageSrc("data:image/png;base64,AAA")).toBe(false);
  expect(isLocalImageSrc("https://example.com/a.png")).toBe(false);
});

test("linkifyLocalFilePaths 仅转换正文与行内代码中的本地路径，跳过围栏代码块与已有链接", () => {
  const input = [
    "查看 `src/main.ts:12` 和 ui/Drawer.tsx:5。",
    "保留已有链接 [README](file:///C:/work/alpha/README.md#L3) 和 ![图](assets/a.png)。",
    "```ts",
    "// 代码块内的 src/ignored.ts:9 不应被转换",
    "```",
  ].join("\n");

  const output = linkifyLocalFilePaths(input);
  expect(output).toContain(`[\`src/main.ts:12\`](${encodePideckFileUrl("src/main.ts:12")})`);
  expect(output).toContain(`[ui/Drawer.tsx:5](${encodePideckFileUrl("ui/Drawer.tsx:5")})`);
  expect(output).toContain("[README](file:///C:/work/alpha/README.md#L3)");
  expect(output).toContain("![图](assets/a.png)");
  expect(output).toContain("// 代码块内的 src/ignored.ts:9 不应被转换");
  expect(output).not.toContain(encodePideckFileUrl("src/ignored.ts:9"));
});

test("extractMarkdownImages 提取正文图片并忽略围栏代码块内的示例", () => {
  const md = [
    "第一张 ![架构图](assets/arch.png \"总览\")",
    "```md",
    "![示例](ignored.png)",
    "```",
    "第二张 ![截图](data:image/png;base64,AAAA)",
  ].join("\n");

  expect(extractMarkdownImages(md)).toEqual([
    { alt: "架构图", src: "assets/arch.png", title: "总览" },
    { alt: "截图", src: "data:image/png;base64,AAAA", title: undefined },
  ]);
});

test("文件抽屉支持以默认编辑器打开、下拉临时切换编辑器与在设置中配置偏好", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.texts().includes("工作目录"));

  // 切换到文件抽屉
  await app.press("文件");
  await app.waitUntil(() => app.texts().includes("README.md"));

  // 直接点击顶部「打开」按钮使用默认编辑器打开当前项目
  await app.press("label:以默认编辑器打开");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已在 VS Code 中打开 Alpha")), { timeout: 3000 });
  await app.press("label:关闭通知");

  // 展开下拉菜单，验证菜单右边界不越出窗口并临时使用 Cursor 打开
  await app.press("label:选择编辑器打开");
  await app.waitUntil(() => app.texts().includes("用编辑器打开当前项目"));
  const menuHeading = app.layout("text:用编辑器打开当前项目");
  const menuPref = app.layout("text:使用默认编辑器直接打开");
  if (!menuHeading || !menuPref) throw new Error("缺少编辑器下拉菜单项");
  expect(menuHeading.x + menuHeading.width).toBeLessThanOrEqual(1280);
  expect(menuPref.x + menuPref.width).toBeLessThanOrEqual(1280);
  expect(app.texts()).toContain("VS Code");
  expect(app.texts()).toContain("Cursor");
  expect(app.texts()).toContain("Zed");
  expect(app.texts()).toContain("IntelliJ IDEA");
  await app.press("Cursor");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已在 Cursor 中打开 Alpha")), { timeout: 3000 });
  await app.press("label:关闭通知");

  // 预览 README.md 后，顶部工具栏同样支持以编辑器打开当前文件
  await app.press("README.md");
  await app.waitUntil(() => app.texts().some((t) => t.includes("PiDeck NSH 重构夹具项目")));
  await app.press("label:以默认编辑器打开");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已在 VS Code 中打开 README.md")), { timeout: 3000 });

  // 打开设置 → 通用 → 外部编辑器：将默认编辑器改为 Cursor，打开方式改为「每次打开时选择」
  await app.press("label:打开设置");
  await app.waitUntil(() => app.texts().includes("外部编辑器"));
  await app.press("label:默认编辑器：Cursor");
  await app.waitUntil(() => app.texts().some((t) => t.includes("默认编辑器已设为 Cursor")), { timeout: 3000 });
  await app.press("label:外部编辑器打开方式：每次打开时选择");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已设为每次打开时选择编辑器")), { timeout: 3000 });
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("外部编辑器"));

  await app.waitFor("id:app-notification", { state: "gone" });

  // 再次点击打开，弹出编辑器选择器，验证「在右侧文件抽屉中预览」与编辑器列表
  await app.press("label:以默认编辑器打开");
  await app.waitUntil(() => app.texts().includes("选择打开方式"));
  await app.press("label:使用 Zed 打开");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已在 Zed 中打开 README.md")), { timeout: 3000 });
});

test("消息内本地文件链接可按偏好打开或抽屉预览，Markdown 图片支持灯箱缩放、切图与关闭", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  // 新建会话并发送包含本地文件链接与两张 Markdown 图片的测试消息
  await app.press("label:新建会话");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));
  await app.type("text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）", "文件链接与图片");
  await app.keyboard.press("enter");

  await app.waitUntil(() => app.shows("label:预览图片 架构图"), { timeout: 5000 });
  await app.waitUntil(() => app.shows("label:预览图片 截图"), { timeout: 5000 });

  // 1. 默认模式下点击消息中的 file:// 链接，直接用默认编辑器打开并带行号
  await app.press("README.md");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已在 VS Code 中打开 README.md:3")), { timeout: 3000 });

  // 2. 切换为「每次打开时选择」，点击行内代码路径，弹窗支持在右侧文件抽屉预览
  await app.press("label:打开设置");
  await app.waitUntil(() => app.texts().includes("外部编辑器"));
  await app.press("label:外部编辑器打开方式：每次打开时选择");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已设为每次打开时选择编辑器")), { timeout: 3000 });
  await app.keyboard.press("escape");

  await app.press("README.md");
  await app.waitUntil(() => app.texts().includes("选择打开方式"));
  await app.press("label:在右侧文件抽屉预览");
  await app.waitUntil(() => app.texts().some((t) => t.includes("PiDeck NSH 重构夹具项目")), { timeout: 3000 });

  // 3. 点击 Markdown 本地图片打开灯箱：验证多图计数、放大、重置、切图、打开原图、Esc 关闭
  await app.press("label:预览图片 架构图");
  await app.waitUntil(() => app.texts().includes("1 / 2"), { timeout: 3000 });
  expect(app.texts()).toContain("100%");

  await app.press("label:放大图片");
  await app.waitUntil(() => app.texts().includes("125%"));

  await app.press("label:重置缩放");
  await app.waitUntil(() => app.texts().includes("100%"));

  await app.press("label:下一张图片");
  await app.waitUntil(() => app.texts().includes("2 / 2"));

  await app.press("label:打开原图");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已用系统查看器打开原图")), { timeout: 3000 });

  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("2 / 2"));
});

const png = new URL("./assets/pideck-app-icon.png", import.meta.url).href;

test("parseFileLinkTarget 与 linkifyLocalFilePaths 支持家目录、@ 引用、括号行列与紧邻中文路径", () => {
  const homeTarget = parseFileLinkTarget("~/.pi/settings.json:4:2", "C:\\work\\alpha");
  expect(homeTarget?.path).toBe("~/.pi/settings.json");
  expect(homeTarget?.line).toBe(4);
  expect(homeTarget?.column).toBe(2);
  expect(homeTarget?.relativePath).toBeUndefined();

  const atRef = parseFileLinkTarget("@src/main.ts:8", "C:\\work\\alpha");
  expect(atRef?.relativePath).toBe("src/main.ts");
  expect(atRef?.line).toBe(8);

  const parenLoc = parseFileLinkTarget("src/app.ts(12,5)", "C:\\work\\alpha");
  expect(parenLoc?.relativePath).toBe("src/app.ts");
  expect(parenLoc?.line).toBe(12);
  expect(parenLoc?.column).toBe(5);
  expect(parenLoc?.displayName).toBe("app.ts:12:5");

  const linked = linkifyLocalFilePaths("请检查src/app.ts(12,5)和~/.pi/settings.json以及@README.md。");
  expect(linked).toContain(`[src/app.ts(12,5)](${encodePideckFileUrl("src/app.ts(12,5)")})`);
  expect(linked).toContain(`[~/.pi/settings.json](${encodePideckFileUrl("~/.pi/settings.json")})`);
  expect(linked).toContain(`[@README.md](${encodePideckFileUrl("@README.md")})`);
});

test("内置分屏编辑器支持从消息与文件抽屉打开、多标签切换、Markdown 预览与保存", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 860, platform: "windows" });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  // 在设置中切换为「内置分屏编辑器」模式
  await app.press("label:打开设置");
  await app.waitUntil(() => app.texts().includes("外部编辑器"));
  await app.press("label:外部编辑器打开方式：内置分屏编辑器");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已设为在内置分屏编辑器中打开")), { timeout: 3000 });
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.texts().includes("外部编辑器"));

  // 新建会话，在用户消息中发送本地路径，验证用户消息中的路径也可点击并在分屏编辑器中打开
  await app.press("label:新建会话");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));
  await app.type("id:composer-input", "帮我看看 README.md");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("text:README.md"), { timeout: 4000 });

  await app.rightClick("text:README.md >> nth=0");
  await app.waitFor("在分屏编辑器中打开");
  await app.keyboard.press("escape");
  await app.press("text:README.md >> nth=0");
  await app.waitUntil(() => app.layout("id:split-editor-pane") !== null, { timeout: 4000 });
  // Markdown 默认打开渲染预览，支持一键切到源码编辑器再切回预览
  await app.waitUntil(() => app.texts().some((t) => t.includes("PiDeck NSH 重构夹具项目")), { timeout: 4000 });
  await app.press("label:切换到源码编辑");
  await app.waitUntil(() => app.layout("label:代码编辑器 README.md") !== null, { timeout: 3000 });
  await app.press("label:切换到文档预览");
  await app.waitUntil(() => app.texts().some((t) => t.includes("PiDeck NSH 重构夹具项目")), { timeout: 3000 });
  await app.press("label:切换到源码编辑");
  await app.waitUntil(() => app.layout("label:代码编辑器 README.md") !== null, { timeout: 3000 });

  // 从文件抽屉再打开一个源码文件，验证多标签切换与关闭分屏
  if (app.shows("任务已完成")) await app.press("label:关闭通知 >> nth=0");
  await app.waitFor("id:app-notification", { state: "gone" });
  await app.press("文件");
  await app.waitUntil(() => app.texts().includes("src"));
  await app.press("src");
  await app.waitUntil(() => app.texts().includes("main.ts"));
  await app.press("main.ts");
  await app.waitUntil(() => app.layout("label:代码编辑器 main.ts") !== null, { timeout: 4000 });

  // 切回 README.md 标签并关闭 main.ts 标签
  await app.press("label:切换编辑器标签 README.md");
  await app.waitUntil(() => app.layout("label:代码编辑器 README.md") !== null, { timeout: 3000 });
  await app.press("label:关闭编辑器标签 main.ts");
  await app.waitUntil(() => app.layout("label:切换编辑器标签 main.ts") === null, { timeout: 3000 });

  // 收起分屏编辑器
  await app.press("label:收起分屏编辑器");
  await app.waitUntil(() => app.layout("id:split-editor-pane") === null, { timeout: 3000 });
});

test("输入框粘贴图片发送后在时间线保留缩略图且支持点击大图预览", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  await app.press("label:新建会话");
  await app.waitUntil(() => app.texts().includes("开始一个新会话"));

  // 切换到支持图片的模型（Claude Sonnet 4.6）
  await app.press("DeepSeek V4 >> nth=0");
  await app.waitUntil(() => app.texts().includes("Claude Sonnet 4.6"), { timeout: 3000 });
  await app.press("Claude Sonnet 4.6");
  await app.waitUntil(() => app.texts().includes("Claude Sonnet 4.6"), { timeout: 3000 });

  await app.paste("id:composer-input", { files: [png] });
  await app.waitFor("label:查看图片 1");

  // 发送前可点击预览
  await app.press("label:查看图片 1");
  await app.waitFor("label:关闭图片预览");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("label:关闭图片预览"));

  // 输入文字并发送
  await app.type("id:composer-input", "看下这张图");
  await app.keyboard.press("enter");

  // 发送后输入框清空，但时间线用户气泡中仍保留可点击缩略图并能打开灯箱
  await app.waitUntil(() => !app.shows("label:移除图片 1"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:查看图片 1"), { timeout: 4000 });
  await app.press("label:查看图片 1");
  await app.waitFor("label:关闭图片预览");
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("label:关闭图片预览"));
});

