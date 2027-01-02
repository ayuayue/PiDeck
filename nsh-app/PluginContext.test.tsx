import { expect, open, test } from "nsh/test";
import overview from "./examples/ui-plugins/work-overview.json";
import { contextSelection } from "./ui/plugins/ContextBlock";
import { createPluginHost } from "./ui/plugins/host";
import { registerPlugins } from "./ui/plugins/registry";

test("上下文：白名单、权限独立、位置与字段严格校验", () => {
  const page = overview.contributes.pages[0];
  const [block, ...buttons] = page.content;
  const errors = (content: unknown[], permissions = overview.permissions) => registerPlugins({ manifests: [
    { ...overview, permissions, contributes: { ...overview.contributes, pages: [{ ...page, content: [...content, ...buttons] }] } },
  ], errors: [] }).errors;
  expect(errors([block])).toEqual([]);
  for (const [field, permission] of [["project.name", "context.project"], ["session.title", "context.session"]]) {
    expect(errors([{ type: "context", fields: [field] }], [permission])).toEqual([]);
    expect(errors([block], [permission]).length).toBe(1);
  }
  for (const permissions of [[], ["storage.project"], [...overview.permissions, "context.all"], [...overview.permissions, "context.project"]]) {
    expect(errors([block], permissions).length).toBe(1);
  }
  for (const fields of [null, "session.title", [], ["session.title", "session.title"], ["project.path"], ["session.messages"], ["session.filePath"], ["provider.key"]]) {
    expect(errors([{ type: "context", fields }]).length).toBe(1);
  }
  for (const content of [[block, block], [{ type: "text", text: "before" }, block], [{ ...block, projectId: "other" }], [{ ...block, sessionId: "s1" }]]) {
    expect(errors(content).length).toBe(1);
  }
});

test("上下文：无项目、过期选择和跨项目会话不可授权", () => {
  const project = { id: "p" };
  const session = { id: "s", projectId: "p" };
  expect(contextSelection(null, session, null, "s")).toEqual({ projectId: null, sessionId: null });
  expect(contextSelection(project, session, "other", "s")).toEqual({ projectId: null, sessionId: null });
  expect(contextSelection(project, session, "p", "other").sessionId).toBe(null);
  expect(contextSelection(project, { ...session, projectId: "other" }, "p", "s").sessionId).toBe(null);
  expect(contextSelection(project, null, "p", null).sessionId).toBe(null);
  expect(contextSelection(project, session, "p", "s")).toEqual({ projectId: "p", sessionId: "s" });
});

test("重新扫描移除上下文插件会关闭页面", () => {
  const host = createPluginHost({ settingsUpdate: async () => ({ ok: true, settings: {} }) }, () => {});
  const settings = { theme: "bright-white", uiPluginPrefs: { [overview.id]: { enabled: true, choice: "default" } } };
  host.load({ settings, uiPlugins: { manifests: [overview], errors: [] } });
  const plugin = host.catalog().plugins.find(p => p.id === overview.id)!;
  host.extensions.surface.set({ plugin, mode: "page", page: plugin.contributes!.pages[0] });
  host.load({ settings, uiPlugins: { manifests: [], errors: [] } });
  expect(host.extensions.surface()).toBe(null);
});

test("工作概览：逐项显示、隐藏、关闭、切换会话和项目、停用后清除授权", async () => {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  const tap = async (label: string) => { await app.waitFor(`label:${label}`); await app.press(`label:${label}`); };
  const shot = async (name: string) => { await app.wait(350); await app.screenshot(`.nsh/context-${name}.png`); };
  const entry = "工作概览 · 工作概览";
  const hidden = () => {
    expect(app.shows("id:context-project.name")).toBe(false);
    expect(app.shows("id:context-session.title")).toBe(false);
  };
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("开发指南");
  await app.waitFor("label:复制工作概览示例");
  await app.scroll("id:plugin-settings-scroll", 240);
  await shot("guide");
  await tap("返回插件列表");
  await tap("插件详情：工作概览");
  await app.waitFor("text:仅在你允许后显示：项目名称 · 会话标题");
  await tap("启用工作概览");
  await shot("detail");
  await tap("关闭设置");
  await tap("项目 Alpha");
  await tap(entry);
  await app.waitFor("text:请先打开此项目的会话。");
  hidden();
  await tap("本次显示项目名称");
  await app.waitFor("id:context-project.name");
  await shot("page");
  await tap("隐藏项目名称");
  hidden();
  await tap("本次显示项目名称");
  await tap("返回工作台");
  await tap(entry);
  await app.waitFor("label:本次显示项目名称");
  hidden();
  await tap("返回工作台");
  await tap("会话 重构 PiDeck");
  await app.setViewport(1440, 900);
  await tap("切换主题");
  await app.press("id:plugin-actions-composer");
  await tap("查看概览 · 工作概览");
  await app.waitFor("id:extension-panel");
  hidden();
  await tap("本次显示会话标题");
  await app.waitFor("id:context-session.title");
  expect(app.shows("id:context-project.name")).toBe(false);
  await tap("本次显示项目名称");
  await shot("panel-dark");
  await tap("会话 修复登录");
  await app.waitFor("label:本次显示会话标题");
  hidden();
  await tap("会话 重构 PiDeck");
  await app.waitFor("label:本次显示会话标题");
  hidden();
  await tap("本次显示项目名称");
  await tap("项目 Beta");
  await app.waitFor("text:请先打开此项目的会话。");
  hidden();
  await tap("本次显示项目名称");
  await tap("打开设置");
  await tap("设置分类 插件系统");
  await tap("插件详情：工作概览");
  await tap("启用工作概览");
  await tap("关闭设置");
  await app.waitUntil(() => !app.shows("id:plugin-context") && !app.shows(`label:${entry}`));
  hidden();
});
