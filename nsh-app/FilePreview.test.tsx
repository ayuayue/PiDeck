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
});

async function workbench() {
  const app = await open("./ui/ShellPreview.tsx", { width: 1280, height: 820, platform: "windows" });
  await app.waitUntil(() => app.shows("label:新建会话"));
  return app;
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
  await app.press("项目说明");
  await app.waitUntil(() => app.texts().includes("三栏工作台"));
  await app.press("源码");
  await app.waitUntil(() => app.texts().some(t => t.includes("# Alpha")));
});

test("文件抽屉：图片放大、二进制十六进制，文件树右键定位", async () => {
  const app = await workbench();
  await app.press("文件");
  await app.press("logo.png");
  await app.waitUntil(() => app.shows("label:预览图片 logo.png"));
  await app.press("label:预览图片 logo.png");
  await app.waitUntil(() => app.texts().includes("100%"));
  await app.keyboard.press("escape");
  await app.press("label:返回文件树");
  await app.rightClick("label:文件 archive.zip");
  await app.press("打开文件位置");
  await app.waitUntil(() => app.texts().some(t => t.includes("文件管理器")));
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
  expect(app.menu()?.map(item => item.label)).toContain("用默认浏览器打开");
  await app.chooseMenuItem("复制链接");
  await app.waitUntil(() => app.texts().includes("已复制链接"));
  await app.rightClick("项目入口");
  expect(app.menu()?.map(item => item.label)).toContain("打开文件位置");
  await app.chooseMenuItem("复制相对路径");
  await app.waitUntil(() => app.texts().includes("已复制相对路径"));
  await app.press("查看标志");
  await app.waitUntil(() => app.texts().includes("100%"));
});
