import { expect, open, test } from "nsh/test";

import { coreApi, type OpenInEditorInput } from "./ui/api";
import { createWorkbench } from "./ui/workbench";
import { documentUrl, fileUrl } from "./ui/LinkActions";

test("文件接口：编辑器收到绝对路径和行列，项目文档只自动读取项目内图片", async () => {
  const opened: OpenInEditorInput[] = [];
  const reads: { projectId?: string; path: string }[] = [];
  const wb = createWorkbench({
    ...coreApi,
    detectEditors: async () => ({ editors: [] }),
    openInEditor: async input => {
      opened.push(input);
      return { ...input, ok: true, editorName: "系统" };
    },
    readLocalImage: async input => {
      reads.push(input);
      return { path: input.path, name: "图.png", size: 1, mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
    },
  });
  wb.projects.set([{
    id: "p", name: "p", kind: "local", path: "C:\\repo", environment: "local", exists: true, pinned: false,
    sortOrder: 0, lastOpenedAt: null, sessionCount: 0, activeSessionCount: 0,
  }]);
  wb.selectedProjectId.set("p");
  const path = "C:\\repo\\src\\文件 (1).ts";
  await wb.openFileLink(fileUrl(path) + "#L12C4");
  expect(opened).toEqual([{ path, editorId: "system", line: 12, column: 4 }]);
  await wb.readLocalImage(documentUrl("../图.png", "docs/README.md"), true);
  await wb.readLocalImage(documentUrl("../../outside.png", "docs/README.md"), true);
  expect(reads).toEqual([{ projectId: "p", path: "图.png" }]);

  await wb.readLocalImage("共享.png");
  await wb.readLocalImage("共享.png", true);
  wb.projects.set([...wb.projects(), { ...wb.projects()[0], id: "q", path: "C:\\other" }]);
  wb.selectedProjectId.set("q");
  await wb.readLocalImage("共享.png", true);
  expect(reads.slice(1)).toEqual([
    { projectId: "p", path: "共享.png", projectOnly: false },
    { projectId: "p", path: "共享.png" },
    { projectId: "q", path: "共享.png" },
  ]);
});

function imageReader() {
  const reads: string[] = [];
  const wb = createWorkbench({
    ...coreApi,
    async readLocalImage({ path }) {
      reads.push(path);
      if (reads.length === 1 && path === "retry.png") throw new Error("图片尚未生成");
      return { path, name: path, size: 1, mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
    },
  });
  return { reads, read: wb.readLocalImage };
}

test("本地图片：并发读取合并，失败后可以重试", async () => {
  const { reads, read } = imageReader();
  expect(await Promise.all([read("retry.png"), read("retry.png")])).toEqual([null, null]);
  const results = await Promise.all(Array.from({ length: 10 }, () => read("retry.png")));
  expect(results.every(result => result?.path === "retry.png")).toBe(true);
  expect(reads.length).toBe(2);
});

test("本地图片：缓存满后只淘汰最久未用的一张", async () => {
  const { reads, read } = imageReader();
  for (let i = 0; i < 8; i++) await read(`${i}.png`);
  await read("0.png");
  await read("8.png");
  for (let i = 0; i <= 8; i++) if (i !== 1) await read(`${i}.png`);
  await read("1.png");
  expect(reads.slice(8)).toEqual(["8.png", "1.png"]);
});

async function workbench() {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.shows("label:新建会话"));
  return app;
}

for (const [platform, manager] of [["windows", "文件资源管理器"], ["macos", "访达"], ["linux", "文件管理器"]] as const) {
  test(`文件抽屉：${platform} 用${manager}打开项目、定位预览文件，不改变默认编辑器`, async () => {
    const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform });
    await app.waitUntil(() => app.shows("label:新建会话"));
    await app.press("文件");
    await app.press("label:选择编辑器打开");
    expect(app.texts()).toContain(`在${manager}中打开`);
    await app.press(`在${manager}中打开`);
    await app.waitUntil(() => app.texts().includes(`已在${manager}中打开 Alpha`));
    await app.press("label:关闭通知");
    await app.press("archive.zip");
    await app.waitUntil(() => app.texts().includes("已截断"));
    await app.press("label:选择编辑器打开");
    await app.press(platform === "linux" ? "在文件管理器中打开所在目录" : `在${manager}中显示`);
    await app.waitUntil(() => app.texts().includes(platform === "linux" ? "已在文件管理器中打开 archive.zip 所在目录" : `已在${manager}中显示 archive.zip`));
    await app.press("label:关闭通知");
    await app.press("label:以默认编辑器打开");
    await app.waitUntil(() => app.texts().includes("已在 VS Code 中打开 archive.zip"));
  });
}

test("文件抽屉：Markdown 和 HTML 支持预览与源码，文档内链接可跳转", async () => {
  const app = await workbench();
  await app.press("文件");
  await app.press("index.html");
  await app.waitUntil(() => app.texts().includes("Alpha 文档"));
  expect(app.texts().join(" ")).not.toContain("hiddenScript");
  await app.press("源码");
  await app.waitUntil(() => app.texts().some(t => t.includes("hiddenScript")));
  await app.press("预览");
  await app.rightClick("项目说明");
  await app.press("复制相对路径");
  await app.waitFor("已复制相对路径");
  expect(app.clipboard()).toBe("README.md");
  await app.press("label:关闭通知");
  await app.press("项目说明");
  await app.waitUntil(() => app.texts().includes("三栏工作台"));
  await app.press("源码");
  await app.waitUntil(() => app.texts().some(t => t.includes("# Alpha")));
});

test("文件抽屉：图片放大、二进制十六进制，文件树右键定位", async () => {
  const app = await workbench();
  await app.press("文件");
  await app.waitFor("label:文件 logo.png");
  const folder = app.layout("label:目录 src");
  const file = app.layout("label:文件 logo.png");
  const openMenu = app.layout("label:选择编辑器打开");
  if (!folder || !file || !openMenu) throw new Error("缺少文件树或编辑器菜单");
  expect(folder.height).toBe(file.height);
  expect(file.height).toBeGreaterThan(28);
  expect(openMenu.width).toBeGreaterThan(24);
  expect(openMenu.height).toBeGreaterThan(24);
  await app.press("logo.png");
  await app.waitUntil(() => app.shows("label:预览图片 logo.png"));
  const image = app.layout("label:预览图片 logo.png");
  if (!image) throw new Error("缺少图片预览");
  expect(image.height).toBeGreaterThan(500);
  await app.press("label:预览图片 logo.png");
  await app.waitUntil(() => app.texts().includes("100%"));
  await app.keyboard.press("escape");
  await app.press("label:返回文件树");
  await app.rightClick("label:文件 archive.zip");
  await app.press("打开文件位置");
  await app.waitUntil(() => app.texts().includes("已在文件资源管理器中显示 archive.zip"));
  await app.press("archive.zip");
  await app.waitUntil(() => app.texts().some(t => t.includes("50 4b 03 04")));
  expect(app.texts()).toContain("已截断");
});

test("回复：同一段内分别右键网页与文件，左键本地图片进入灯箱", async () => {
  const app = await workbench();
  await app.press("label:新建会话");
  await app.type("text:在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）", "测试链接操作");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("官方网站"));
  await app.rightClick("官方网站");
  await app.waitFor("用默认浏览器打开");
  expect(app.shows("打开文件位置")).toBe(false);
  await app.press("复制链接");
  await app.waitUntil(() => app.texts().includes("已复制链接"));
  expect(app.clipboard()).toBe("https://example.com/a?q=1");
  await app.rightClick("项目入口");
  await app.waitFor("打开文件位置");
  expect(app.shows("用默认浏览器打开")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("打开文件位置"));
  await app.rightClick("项目入口");
  await app.keyboard.press("end");
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("已复制相对路径"));
  expect(app.clipboard()).toBe("src/main.ts");
  await app.press("查看标志");
  await app.waitUntil(() => app.texts().includes("100%"));
});
