import { expect, open, test } from "nsh/test";
import { createEditorPaneState } from "./ui/editorPaneState";
import type { EditorPaneTab } from "./ui/workbench";

function tab(id: string, patch: Partial<EditorPaneTab> = {}): EditorPaneTab {
  return {
    id, requestPath: id, displayPath: id, absolutePath: id, name: id,
    size: 0, binary: false, truncated: false, writable: true,
    savedContent: "original", content: "original", loading: false, saving: false,
    error: "", jumpSeq: 0, previewMode: false, ...patch,
  };
}

test("批量关闭原子清空编辑器状态，重复关闭和重新打开不复活旧标签", () => {
  const pane = createEditorPaneState();
  pane.tabs.set([tab("first"), tab("second")]);
  pane.activeId.set("second");
  pane.open.set(true);
  expect(pane.closeAll()).toBe(true);
  expect(pane.tabs()).toEqual([]);
  expect(pane.activeId()).toBeNull();
  expect(pane.activeTab()).toBeNull();
  expect(pane.open()).toBe(false);
  expect(pane.closeAll()).toBe(true);
  pane.open.set(true);
  expect(pane.activeTab()).toBeNull();
});

test("未保存修改阻止整批关闭，明确放弃才关闭；保存中的文件始终阻止关闭", () => {
  const pane = createEditorPaneState();
  const original = [tab("clean"), tab("dirty", { content: "modified", loading: true })];
  pane.tabs.set(original);
  pane.activeId.set("dirty");
  pane.open.set(true);
  expect(pane.closeAll()).toBe(false);
  expect(pane.tabs()).toEqual(original);
  expect(pane.activeId()).toBe("dirty");
  expect(pane.open()).toBe(true);
  pane.tabs.set([tab("saving", { saving: true })]);
  expect(pane.closeAll(true)).toBe(false);
  expect(pane.tabs().length).toBe(1);
  pane.tabs.set(original);
  expect(pane.closeAll(true)).toBe(true);
  expect(pane.tabs()).toEqual([]);
});

for (const dark of [false, true]) {
  test(`分屏编辑器一键清空、收起保留与未保存确认（${dark ? "暗色" : "浅色"}）`, async () => {
    const app = await open("./testing/EditorPanePreview.tsx", { width: 1040, height: 640, platform: "windows" });
    await app.waitFor("label:打开测试文件");
    if (dark) await app.press("label:切换主题");
    await app.press("label:打开测试文件");
    await app.waitFor("label:代码编辑器 main.ts");
    expect(app.texts()).toContain("标签数 2");
    await app.press("label:收起分屏编辑器");
    expect(app.shows("id:split-editor-pane")).toBe(false);
    expect(app.texts()).toContain("标签数 2");
    await app.press("label:打开分屏编辑器");
    await app.waitFor("label:代码编辑器 main.ts");
    await app.press("label:关闭全部编辑器标签");
    await app.waitUntil(() => !app.shows("id:split-editor-pane"));
    expect(app.texts()).toContain("标签数 0");
    expect(app.texts()).toContain("活动标签 无");
    await app.press("label:打开分屏编辑器");
    await app.waitFor("text:分屏编辑器已就绪");
    expect(app.shows("label:切换编辑器标签 README.md")).toBe(false);
    await app.press("label:打开测试文件");
    await app.waitFor("label:代码编辑器 main.ts");
    await app.type("label:代码编辑器 main.ts", "// 未保存的修改\n");
    await app.press("label:关闭全部编辑器标签");
    await app.waitFor("label:确认关闭全部编辑器标签");
    expect(app.texts().some((text) => text.includes("有 1 个文件有未保存修改"))).toBe(true);
    await app.press("label:取消关闭全部标签");
    expect(app.texts()).toContain("标签数 2");
    expect(app.shows("label:代码编辑器 main.ts")).toBe(true);
    await app.press("label:关闭全部编辑器标签");
    await app.waitFor("label:确认关闭全部编辑器标签");
    await app.keyboard.press("escape");
    expect(app.shows("label:确认关闭全部编辑器标签")).toBe(false);
    expect(app.texts()).toContain("标签数 2");
    await app.press("label:关闭全部编辑器标签");
    await app.waitFor("label:放弃修改并关闭全部");
    await app.press("label:放弃修改并关闭全部");
    await app.waitUntil(() => !app.shows("id:split-editor-pane"));
    expect(app.texts()).toContain("标签数 0");
    await app.press("label:打开测试文件");
    await app.waitFor("label:代码编辑器 main.ts");
    await app.press("label:关闭全部编辑器标签");
    await app.waitUntil(() => !app.shows("id:split-editor-pane"));
    expect(app.shows("label:确认关闭全部编辑器标签")).toBe(false);
    expect(app.texts()).toContain("标签数 0");
  });
}

test("顶栏编辑器计数只在分屏打开时显示，收起隐藏、重开恢复", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1440, height: 900, platform: "windows" });
  await app.press("label:新建会话");
  await app.waitFor("text:开始一个新会话");
  await app.type("id:composer-input", "帮我看看 README.md");
  await app.keyboard.press("enter");
  await app.waitFor("text:README.md");
  await app.rightClick("text:README.md >> nth=0");
  await app.waitFor("在分屏编辑器中打开");
  await app.press("label:在分屏编辑器中打开");
  await app.waitFor("label:关闭分屏编辑器");
  expect(app.shows("id:titlebar-editor-count")).toBe(true);
  await app.press("label:关闭分屏编辑器");
  expect(app.shows("id:titlebar-editor-count")).toBe(false);
  await app.press("label:打开分屏编辑器");
  expect(app.shows("id:titlebar-editor-count")).toBe(true);
});
